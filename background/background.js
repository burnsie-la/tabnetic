// ─── Tab Magnet: Background Service ───────────────────────────────────────────

const SNAPSHOT_KEY = "tabmagnet_snapshots";
const MAX_SNAPSHOTS = 10;

// ─── Utility: extract domain from URL ────────────────────────────────────────

function getDomain(url) {
  try {
    const u = new URL(url);
    // Group about:, moz-extension:, etc. under their scheme
    if (!u.hostname) return u.protocol.replace(":", "");
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "other";
  }
}

// ─── Utility: pick a deterministic color from the available set ──────────────

const GROUP_COLORS = [
  "blue", "red", "yellow", "green", "pink",
  "purple", "cyan", "orange", "grey"
];

function colorForDomain(domain) {
  let hash = 0;
  for (let i = 0; i < domain.length; i++) {
    hash = (hash * 31 + domain.charCodeAt(i)) | 0;
  }
  return GROUP_COLORS[Math.abs(hash) % GROUP_COLORS.length];
}

// ─── Utility: readable group name from domain ────────────────────────────────

function labelForDomain(domain) {
  // Turn "docs.google.com" → "Google Docs", "github.com" → "GitHub", etc.
  const friendly = {
    "github.com": "GitHub",
    "docs.google.com": "Google Docs",
    "drive.google.com": "Google Drive",
    "mail.google.com": "Gmail",
    "youtube.com": "YouTube",
    "reddit.com": "Reddit",
    "stackoverflow.com": "Stack Overflow",
    "twitter.com": "Twitter",
    "x.com": "X",
    "notion.so": "Notion",
    "figma.com": "Figma",
    "slack.com": "Slack",
    "discord.com": "Discord",
    "linkedin.com": "LinkedIn",
    "amazon.com": "Amazon",
    "wikipedia.org": "Wikipedia",
    "about": "Browser Pages",
    "moz-extension": "Extensions",
  };
  if (friendly[domain]) return friendly[domain];

  // Strip TLD and capitalize: "example.co.uk" → "Example"
  const parts = domain.split(".");
  const name = parts.length > 2 ? parts.slice(0, -2).join(".") : parts[0];
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ─── Snapshot: save current window layout before merge ───────────────────────

async function takeSnapshot() {
  const windows = await browser.windows.getAll({ populate: true });
  const snapshot = {
    id: Date.now(),
    date: new Date().toISOString(),
    windows: windows
      .filter((w) => w.type === "normal")
      .map((w) => ({
        id: w.id,
        focused: w.focused,
        tabs: w.tabs.map((t) => ({
          url: t.url,
          title: t.title,
          pinned: t.pinned,
          cookieStoreId: t.cookieStoreId || "firefox-default",
          active: t.active,
        })),
      })),
  };

  const data = await browser.storage.local.get(SNAPSHOT_KEY);
  const snapshots = data[SNAPSHOT_KEY] || [];
  snapshots.unshift(snapshot);
  // Keep only the most recent N
  if (snapshots.length > MAX_SNAPSHOTS) snapshots.length = MAX_SNAPSHOTS;
  await browser.storage.local.set({ [SNAPSHOT_KEY]: snapshots });
  return snapshot;
}

// ─── Snapshot: restore a previous layout ─────────────────────────────────────

async function restoreSnapshot(snapshotId) {
  const data = await browser.storage.local.get(SNAPSHOT_KEY);
  const snapshots = data[SNAPSHOT_KEY] || [];
  const snapshot = snapshots.find((s) => s.id === snapshotId);
  if (!snapshot) throw new Error("Snapshot not found");

  // Helper: extensions cannot open privileged about: URLs (except about:blank).
  function safeUrl(url) {
    if (!url) return "about:blank";
    if (url.startsWith("about:") && url !== "about:blank") return "about:blank";
    if (url.startsWith("chrome:")) return "about:blank";
    if (url.startsWith("moz-extension:")) return "about:blank";
    if (url.startsWith("data:")) return "about:blank";
    return url;
  }

  function normalizeUrl(url) {
    return url.replace(/\/$/, "").replace(/#.*$/, "");
  }

  // ── 1. Identify merge survivors vs new tabs ──
  // mergedTabUrls = the set of normalized URLs that existed right after the merge.
  // Any current tab whose URL is in this set is a "merge survivor" and should be
  // closed (it's being restored to its original window). Any tab NOT in this set
  // was opened after the merge and should be kept.
  const mergedUrlSet = new Set(snapshot.mergedTabUrls || []);
  const hasMergedUrls = mergedUrlSet.size > 0;

  // Collect all current windows and their tabs
  const currentWindows = await browser.windows.getAll({ populate: true });
  const currentWindowIds = currentWindows
    .filter((w) => w.type === "normal")
    .map((w) => w.id);

  // ── 2. Recreate each snapshotted window ──
  const newWindowIds = [];
  for (const winData of snapshot.windows) {
    if (!winData.tabs || winData.tabs.length === 0) continue;

    const firstTab = winData.tabs[0];
    let newWin;
    try {
      newWin = await browser.windows.create({ url: safeUrl(firstTab.url) });
    } catch (err) {
      console.warn("Tab Magnet: failed to create window during restore", err);
      continue;
    }

    newWindowIds.push(newWin.id);

    if (firstTab.pinned) {
      const tabs = await browser.tabs.query({ windowId: newWin.id });
      if (tabs[0]) {
        try {
          await browser.tabs.update(tabs[0].id, { pinned: true });
        } catch { /* pinning may fail on about:blank */ }
      }
    }

    for (let i = 1; i < winData.tabs.length; i++) {
      const t = winData.tabs[i];
      try {
        await browser.tabs.create({
          windowId: newWin.id,
          url: safeUrl(t.url),
          pinned: t.pinned || false,
          cookieStoreId:
            t.cookieStoreId && t.cookieStoreId !== "firefox-default"
              ? t.cookieStoreId
              : undefined,
        });
      } catch (err) {
        console.warn("Tab Magnet: failed to create tab during restore", err);
      }
    }
  }

  if (newWindowIds.length === 0) {
    return { restored: false, windowCount: 0 };
  }

  // ── 3. Clean up current windows ──
  if (hasMergedUrls) {
    // Smart cleanup: only close merge survivors, keep new tabs
    for (const winId of currentWindowIds) {
      if (newWindowIds.includes(winId)) continue;

      const tabs = await browser.tabs.query({ windowId: winId });
      const survivors = [];
      const newTabs = [];

      for (const tab of tabs) {
        const norm = normalizeUrl(tab.url);
        if (mergedUrlSet.has(norm)) {
          survivors.push(tab);
          // Remove from the set so each merged URL is only matched once.
          // This prevents a single merged URL from matching multiple new
          // tabs with the same URL (e.g. two about:newtab instances).
          mergedUrlSet.delete(norm);
        } else {
          newTabs.push(tab);
        }
      }

      if (newTabs.length === 0) {
        // No new tabs in this window — close it entirely
        try {
          await browser.windows.remove(winId);
        } catch { /* already gone */ }
      } else {
        // This window has new tabs — close only the survivors
        for (const tab of survivors) {
          try {
            await browser.tabs.remove(tab.id);
          } catch { /* tab may already be gone */ }
        }
      }
    }
  } else {
    // Fallback for older snapshots without mergedTabUrls: close all old windows
    for (const winId of currentWindowIds) {
      if (newWindowIds.includes(winId)) continue;
      try {
        await browser.windows.remove(winId);
      } catch { /* already gone */ }
    }
  }

  return { restored: true, windowCount: newWindowIds.length };
}

// ─── Duplicate detection ─────────────────────────────────────────────────────

function findDuplicates(tabs) {
  const seen = new Map(); // url → first tab info
  const duplicates = []; // tab ids that are dupes

  for (const tab of tabs) {
    const normalizedUrl = tab.url.replace(/\/$/, "").replace(/#.*$/, "");
    if (seen.has(normalizedUrl)) {
      duplicates.push({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        keepId: seen.get(normalizedUrl).id,
      });
    } else {
      seen.set(normalizedUrl, tab);
    }
  }
  return duplicates;
}

// ─── Core: merge selected windows into current ──────────────────────────────

async function mergeWindows(targetWindowId, sourceWindowIds, options = {}) {
  const {
    removeDuplicates = true,
    autoGroup = true,
    closeSources = true,
  } = options;

  // 1. Snapshot first
  const snapshot = await takeSnapshot();

  // 2. Gather all tabs from source windows
  const allSourceTabs = [];
  for (const winId of sourceWindowIds) {
    try {
      const tabs = await browser.tabs.query({ windowId: winId });
      allSourceTabs.push(...tabs);
    } catch {
      // Window may have been closed already
    }
  }

  if (allSourceTabs.length === 0) {
    return { moved: 0, duplicatesRemoved: 0, groups: 0, snapshotId: snapshot.id };
  }

  // 3. Duplicate detection across ALL tabs (target + sources)
  const targetTabs = await browser.tabs.query({ windowId: targetWindowId });
  const allTabs = [...targetTabs, ...allSourceTabs];
  let duplicatesRemoved = 0;
  const removedIds = new Set();

  if (removeDuplicates) {
    const dupes = findDuplicates(allTabs);
    const dupeIds = new Set(dupes.map((d) => d.id));

    if (dupeIds.size > 0) {
      // Remove duplicates from source tabs
      const toRemove = allSourceTabs.filter((t) => dupeIds.has(t.id));
      for (const t of toRemove) {
        try {
          await browser.tabs.remove(t.id);
          removedIds.add(t.id);
        } catch { /* already gone */ }
      }
      duplicatesRemoved = toRemove.length;

      // Also remove dupes in the target window
      const targetDupes = targetTabs.filter((t) => dupeIds.has(t.id));
      for (const t of targetDupes) {
        try {
          await browser.tabs.remove(t.id);
          removedIds.add(t.id);
        } catch { /* already gone */ }
      }
      duplicatesRemoved += targetDupes.length;
    }
  }

  // 4. Move surviving source tabs to the target window
  const survivingIds = allSourceTabs
    .filter((t) => !removedIds.has(t.id))
    .map((t) => t.id);

  if (survivingIds.length > 0) {
    try {
      await browser.tabs.move(survivingIds, {
        windowId: targetWindowId,
        index: -1,
      });
    } catch (err) {
      console.error("Tab Magnet: move error", err);
    }
  }

  // 5. Close source windows
  if (closeSources) {
    for (const winId of sourceWindowIds) {
      try {
        await browser.windows.remove(winId);
      } catch { /* already closed or is target */ }
    }
  }

  // 6. Auto-group by domain
  let groupsCreated = 0;
  if (autoGroup) {
    groupsCreated = await groupTabsByDomain(targetWindowId);
  }

  // 7. Capture post-merge tab state so restore knows which tabs are "merge survivors"
  //    vs tabs opened after the merge. We save normalized URLs of every tab in the
  //    target window right now. On restore, any current tab matching this set gets
  //    closed (it's being restored elsewhere), and any tab NOT in this set is new
  //    and stays in the current window.
  try {
    const postMergeTabs = await browser.tabs.query({ windowId: targetWindowId });
    const mergedTabUrls = postMergeTabs.map((t) =>
      t.url.replace(/\/$/, "").replace(/#.*$/, "")
    );

    // Attach to the snapshot we just created
    const data = await browser.storage.local.get(SNAPSHOT_KEY);
    const snapshots = data[SNAPSHOT_KEY] || [];
    if (snapshots.length > 0 && snapshots[0].id === snapshot.id) {
      snapshots[0].mergedTabUrls = mergedTabUrls;
      await browser.storage.local.set({ [SNAPSHOT_KEY]: snapshots });
    }
  } catch (err) {
    console.warn("Tab Magnet: failed to save post-merge tab state", err);
  }

  return {
    moved: survivingIds.length,
    duplicatesRemoved,
    groups: groupsCreated,
    snapshotId: snapshot.id,
  };
}

// ─── Auto-group tabs by domain ───────────────────────────────────────────────

async function groupTabsByDomain(windowId) {
  const tabs = await browser.tabs.query({ windowId });

  // Bucket non-pinned tabs by domain
  const buckets = new Map();
  for (const tab of tabs) {
    if (tab.pinned) continue;
    const domain = getDomain(tab.url);
    if (!buckets.has(domain)) buckets.set(domain, []);
    buckets.get(domain).push(tab.id);
  }

  let groupsCreated = 0;

  for (const [domain, tabIds] of buckets) {
    // Only group if there are 2+ tabs from the same domain
    if (tabIds.length < 2) continue;

    try {
      const groupId = await browser.tabs.group({
        tabIds,
        createProperties: { windowId },
      });

      // Set title and color via tabGroups API
      await browser.tabGroups.update(groupId, {
        title: labelForDomain(domain),
        color: colorForDomain(domain),
        collapsed: tabIds.length > 5, // auto-collapse large groups
      });

      groupsCreated++;
    } catch (err) {
      console.warn(`Tab Magnet: could not group "${domain}"`, err);
    }
  }

  return groupsCreated;
}

// ─── Split: send a tab group to its own window ──────────────────────────────

async function splitGroupToWindow(groupId) {
  const tabs = await browser.tabs.query({});
  const groupTabs = tabs.filter((t) => t.groupId === groupId);

  if (groupTabs.length === 0) return { moved: 0 };

  // Create a new window with the first tab
  const first = groupTabs[0];
  const newWin = await browser.windows.create({ tabId: first.id });

  // Move the rest
  if (groupTabs.length > 1) {
    const restIds = groupTabs.slice(1).map((t) => t.id);
    await browser.tabs.move(restIds, {
      windowId: newWin.id,
      index: -1,
    });
  }

  return { moved: groupTabs.length, windowId: newWin.id };
}

// ─── Gather info for the popup ───────────────────────────────────────────────

async function getWindowInfo() {
  const windows = await browser.windows.getAll({ populate: true });
  return windows
    .filter((w) => w.type === "normal")
    .map((w) => ({
      id: w.id,
      focused: w.focused,
      tabCount: w.tabs.length,
      tabs: w.tabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title || t.url,
        favIconUrl: t.favIconUrl,
        pinned: t.pinned,
        cookieStoreId: t.cookieStoreId,
        groupId: t.groupId,
        active: t.active,
      })),
    }));
}

async function getSnapshots() {
  const data = await browser.storage.local.get(SNAPSHOT_KEY);
  return (data[SNAPSHOT_KEY] || []).map((s) => ({
    id: s.id,
    date: s.date,
    windowCount: s.windows.length,
    totalTabs: s.windows.reduce((sum, w) => sum + w.tabs.length, 0),
  }));
}

async function getTabGroups(windowId) {
  try {
    const tabs = await browser.tabs.query({ windowId });
    const groupIds = [...new Set(tabs.map((t) => t.groupId).filter((g) => g !== -1))];
    const groups = [];
    for (const gid of groupIds) {
      try {
        const group = await browser.tabGroups.get(gid);
        const count = tabs.filter((t) => t.groupId === gid).length;
        groups.push({ ...group, tabCount: count });
      } catch { /* group may not exist */ }
    }
    return groups;
  } catch {
    return [];
  }
}

// ─── Message handler ─────────────────────────────────────────────────────────

browser.runtime.onMessage.addListener((msg, sender) => {
  switch (msg.action) {
    case "getWindowInfo":
      return getWindowInfo();

    case "getSnapshots":
      return getSnapshots();

    case "getTabGroups":
      return getTabGroups(msg.windowId);

    case "merge":
      return mergeWindows(msg.targetWindowId, msg.sourceWindowIds, msg.options);

    case "restoreSnapshot":
      return restoreSnapshot(msg.snapshotId);

    case "splitGroup":
      return splitGroupToWindow(msg.groupId);

    case "groupByDomain":
      return groupTabsByDomain(msg.windowId);

    default:
      return Promise.resolve({ error: "Unknown action" });
  }
});

// ─── Context menu: split group to new window ─────────────────────────────────

// MV3 Event Pages: register menus in onInstalled so they persist across
// restarts without duplicate-ID errors on every wake.
browser.runtime.onInstalled.addListener(() => {
  browser.contextMenus.create({
    id: "tabmagnet-split-group",
    title: "Tab Magnet: Split this group to new window",
    contexts: ["tab"],
  });
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "tabmagnet-split-group" && tab) {
    if (tab.groupId && tab.groupId !== -1) {
      await splitGroupToWindow(tab.groupId);
    }
  }
});

console.log("Tab Magnet: background loaded");
