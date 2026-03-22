// ─── Tab Magnet: Popup Controller ─────────────────────────────────────────────

let currentWindowId = null;
let windowData = [];
let selectedWindowIds = new Set();

// ─── Init ────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  // Determine current window
  const currentWin = await browser.windows.getCurrent();
  currentWindowId = currentWin.id;

  // Wire up navigation
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Wire up action buttons
  document.getElementById("btn-merge").addEventListener("click", doMerge);
  document.getElementById("btn-select-all").addEventListener("click", toggleSelectAll);

  // Load the merge view
  await loadMergeView();
});

// ─── View switching ──────────────────────────────────────────────────────────

function switchView(view) {
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  document.querySelector(`.nav-btn[data-view="${view}"]`).classList.add("active");

  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.getElementById(`view-${view}`).classList.add("active");

  if (view === "groups") loadGroupsView();
  if (view === "history") loadHistoryView();
}

// ─── Merge View ──────────────────────────────────────────────────────────────

async function loadMergeView() {
  windowData = await browser.runtime.sendMessage({ action: "getWindowInfo" });
  const container = document.getElementById("window-list");

  if (windowData.length <= 1) {
    container.innerHTML = `
      <div class="single-window-msg">
        Only <strong>1 window</strong> is open — nothing to merge.<br>
        Open more windows and click the icon again.
      </div>`;
    document.getElementById("btn-merge").disabled = true;
    document.getElementById("btn-select-all").style.display = "none";
    document.getElementById("merge-stats").innerHTML = "";
    return;
  }

  selectedWindowIds.clear();
  container.innerHTML = "";

  // Find duplicates across all tabs
  const allTabs = windowData.flatMap((w) => w.tabs);
  const dupeUrls = findDuplicateUrls(allTabs);

  for (const win of windowData) {
    const isCurrent = win.id === currentWindowId;
    const card = document.createElement("div");
    card.className = `window-card${isCurrent ? " is-current" : ""}`;
    card.dataset.winId = win.id;

    // Header
    const header = document.createElement("div");
    header.className = "window-header";

    if (!isCurrent) {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "window-checkbox";
      cb.checked = true;
      selectedWindowIds.add(win.id);
      card.classList.add("selected");
      cb.addEventListener("change", () => {
        if (cb.checked) {
          selectedWindowIds.add(win.id);
          card.classList.add("selected");
        } else {
          selectedWindowIds.delete(win.id);
          card.classList.remove("selected");
        }
        updateMergeStats();
      });
      header.appendChild(cb);
    }

    const title = document.createElement("span");
    title.className = "window-title";
    const activeTab = win.tabs.find((t) => t.active);
    title.textContent = isCurrent ? "Current window" : truncate(activeTab?.title || "Window", 30);
    if (isCurrent) {
      const badge = document.createElement("span");
      badge.className = "current-badge";
      badge.textContent = "target";
      title.appendChild(badge);
    }
    header.appendChild(title);

    const count = document.createElement("span");
    count.className = "window-tab-count";
    count.textContent = `${win.tabCount}`;
    header.appendChild(count);

    const expand = document.createElement("button");
    expand.className = "window-expand";
    expand.innerHTML = "&#9662;";
    expand.addEventListener("click", (e) => {
      e.stopPropagation();
      const tabs = card.querySelector(".window-tabs");
      tabs.classList.toggle("open");
      expand.innerHTML = tabs.classList.contains("open") ? "&#9652;" : "&#9662;";
    });
    header.appendChild(expand);

    // Click header to toggle checkbox
    header.addEventListener("click", (e) => {
      if (isCurrent) return;
      if (e.target.tagName === "BUTTON" || e.target.tagName === "INPUT") return;
      const cb = header.querySelector(".window-checkbox");
      if (cb) cb.click();
    });

    card.appendChild(header);

    // Tab list (collapsed by default)
    const tabsDiv = document.createElement("div");
    tabsDiv.className = "window-tabs";

    for (const tab of win.tabs) {
      const row = document.createElement("div");
      row.className = "tab-row";

      if (tab.favIconUrl && tab.favIconUrl.startsWith("http")) {
        const icon = document.createElement("img");
        icon.className = "tab-favicon";
        icon.src = tab.favIconUrl;
        icon.onerror = () => {
          icon.replaceWith(createPlaceholder());
        };
        row.appendChild(icon);
      } else {
        row.appendChild(createPlaceholder());
      }

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-title";
      titleSpan.textContent = tab.title || tab.url;
      titleSpan.title = tab.url;
      row.appendChild(titleSpan);

      if (tab.pinned) {
        const pin = document.createElement("span");
        pin.className = "tab-pinned";
        pin.textContent = "PIN";
        row.appendChild(pin);
      }

      if (tab.cookieStoreId && tab.cookieStoreId !== "firefox-default") {
        const ctr = document.createElement("span");
        ctr.className = "tab-container";
        ctr.textContent = friendlyContainer(tab.cookieStoreId);
        row.appendChild(ctr);
      }

      const normalized = normalizeUrl(tab.url);
      if (dupeUrls.has(normalized) && dupeUrls.get(normalized) > 1) {
        const dupe = document.createElement("span");
        dupe.className = "tab-dupe";
        dupe.textContent = "DUPE";
        row.appendChild(dupe);
      }

      tabsDiv.appendChild(row);
    }

    card.appendChild(tabsDiv);
    container.appendChild(card);
  }

  document.getElementById("btn-select-all").textContent = "Deselect all";
  updateMergeStats();
}

function findDuplicateUrls(tabs) {
  const counts = new Map();
  for (const t of tabs) {
    const url = normalizeUrl(t.url);
    counts.set(url, (counts.get(url) || 0) + 1);
  }
  return counts;
}

function normalizeUrl(url) {
  return url.replace(/\/$/, "").replace(/#.*$/, "");
}

function updateMergeStats() {
  const stats = document.getElementById("merge-stats");
  const btn = document.getElementById("btn-merge");

  if (selectedWindowIds.size === 0) {
    stats.innerHTML = `<span class="stat">Select windows to merge into the current one</span>`;
    btn.disabled = true;
    return;
  }

  const selectedWins = windowData.filter((w) => selectedWindowIds.has(w.id));
  const tabCount = selectedWins.reduce((s, w) => s + w.tabCount, 0);

  // Count potential duplicates
  const targetTabs = windowData.find((w) => w.id === currentWindowId)?.tabs || [];
  const sourceTabs = selectedWins.flatMap((w) => w.tabs);
  const allTabs = [...targetTabs, ...sourceTabs];
  const dupeCounts = findDuplicateUrls(allTabs);
  let dupeCount = 0;
  for (const [, count] of dupeCounts) {
    if (count > 1) dupeCount += count - 1;
  }

  let html = `<span class="stat"><span class="stat-accent">${tabCount}</span> tabs from <span class="stat-accent">${selectedWindowIds.size}</span> window${selectedWindowIds.size > 1 ? "s" : ""}</span>`;
  if (dupeCount > 0) {
    html += `<span class="stat"><span class="stat-danger">${dupeCount}</span> dupe${dupeCount > 1 ? "s" : ""}</span>`;
  }
  stats.innerHTML = html;
  btn.disabled = false;
}

function toggleSelectAll() {
  const allOtherWins = windowData.filter((w) => w.id !== currentWindowId);
  const allSelected = allOtherWins.every((w) => selectedWindowIds.has(w.id));

  document.querySelectorAll(".window-card:not(.is-current) .window-checkbox").forEach((cb) => {
    cb.checked = !allSelected;
    const card = cb.closest(".window-card");
    const winId = parseInt(card.dataset.winId);
    if (!allSelected) {
      selectedWindowIds.add(winId);
      card.classList.add("selected");
    } else {
      selectedWindowIds.delete(winId);
      card.classList.remove("selected");
    }
  });

  document.getElementById("btn-select-all").textContent = allSelected ? "Select all" : "Deselect all";
  updateMergeStats();
}

async function doMerge() {
  const btn = document.getElementById("btn-merge");
  btn.disabled = true;
  btn.textContent = "Merging…";

  const options = {
    removeDuplicates: document.getElementById("opt-dedup").checked,
    autoGroup: document.getElementById("opt-group").checked,
    closeSources: true,
  };

  try {
    const result = await browser.runtime.sendMessage({
      action: "merge",
      targetWindowId: currentWindowId,
      sourceWindowIds: [...selectedWindowIds],
      options,
    });

    let msg = `Merged ${result.moved} tab${result.moved !== 1 ? "s" : ""}`;
    if (result.duplicatesRemoved > 0) msg += `, removed ${result.duplicatesRemoved} dupe${result.duplicatesRemoved !== 1 ? "s" : ""}`;
    if (result.groups > 0) msg += `, created ${result.groups} group${result.groups !== 1 ? "s" : ""}`;

    showToast(msg);

    // Refresh
    setTimeout(() => loadMergeView(), 400);
  } catch (err) {
    showToast("Merge failed: " + err.message, true);
  }

  btn.disabled = false;
  btn.innerHTML = `<svg viewBox="0 0 20 20" width="14" height="14"><path d="M4 6h4l4 4-4 4H4M16 6h-4l-4 4 4 4h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> Merge here`;
}

// ─── Groups View ─────────────────────────────────────────────────────────────

async function loadGroupsView() {
  const container = document.getElementById("groups-list");
  const actionsDiv = document.getElementById("groups-actions");

  const groups = await browser.runtime.sendMessage({
    action: "getTabGroups",
    windowId: currentWindowId,
  });

  if (!groups || groups.length === 0) {
    container.innerHTML = `<p class="empty-state">No tab groups in the current window.<br>Merge windows with auto-grouping enabled to create groups.</p>`;
    actionsDiv.style.display = "none";
    return;
  }

  container.innerHTML = "";
  actionsDiv.style.display = "flex";

  // Wire up re-group button (only once)
  const regroupBtn = document.getElementById("btn-regroup");
  const newBtn = regroupBtn.cloneNode(true);
  regroupBtn.parentNode.replaceChild(newBtn, regroupBtn);
  newBtn.addEventListener("click", async () => {
    await browser.runtime.sendMessage({ action: "groupByDomain", windowId: currentWindowId });
    showToast("Tabs re-grouped by domain");
    loadGroupsView();
  });

  for (const group of groups) {
    const card = document.createElement("div");
    card.className = "group-card";

    const dot = document.createElement("div");
    dot.className = `group-color gc-${group.color || "grey"}`;
    card.appendChild(dot);

    const info = document.createElement("div");
    info.className = "group-info";
    const name = document.createElement("div");
    name.className = "group-name";
    name.textContent = group.title || "Untitled group";
    info.appendChild(name);
    const countSpan = document.createElement("div");
    countSpan.className = "group-count";
    countSpan.textContent = `${group.tabCount} tab${group.tabCount !== 1 ? "s" : ""}${group.collapsed ? " · collapsed" : ""}`;
    info.appendChild(countSpan);
    card.appendChild(info);

    const splitBtn = document.createElement("button");
    splitBtn.className = "group-split-btn";
    splitBtn.textContent = "Split to window";
    splitBtn.addEventListener("click", async () => {
      const result = await browser.runtime.sendMessage({
        action: "splitGroup",
        groupId: group.id,
      });
      showToast(`Moved ${result.moved} tab${result.moved !== 1 ? "s" : ""} to new window`);
      loadGroupsView();
    });
    card.appendChild(splitBtn);

    container.appendChild(card);
  }
}

// ─── History View ────────────────────────────────────────────────────────────

async function loadHistoryView() {
  const container = document.getElementById("snapshot-list");
  const snapshots = await browser.runtime.sendMessage({ action: "getSnapshots" });

  if (!snapshots || snapshots.length === 0) {
    container.innerHTML = `<p class="empty-state">No snapshots yet.<br>Each merge automatically saves a snapshot of your window layout.</p>`;
    return;
  }

  container.innerHTML = "";

  for (const snap of snapshots) {
    const card = document.createElement("div");
    card.className = "snapshot-card";

    const icon = document.createElement("div");
    icon.className = "snapshot-icon";
    icon.innerHTML = `<svg viewBox="0 0 20 20" width="16" height="16"><polyline points="1 4 1 10 7 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    card.appendChild(icon);

    const info = document.createElement("div");
    info.className = "snapshot-info";
    const dateDiv = document.createElement("div");
    dateDiv.className = "snapshot-date";
    dateDiv.textContent = formatDate(snap.date);
    info.appendChild(dateDiv);
    const meta = document.createElement("div");
    meta.className = "snapshot-meta";
    meta.textContent = `${snap.windowCount} window${snap.windowCount !== 1 ? "s" : ""} · ${snap.totalTabs} tab${snap.totalTabs !== 1 ? "s" : ""}`;
    info.appendChild(meta);
    card.appendChild(info);

    const restoreBtn = document.createElement("button");
    restoreBtn.className = "snapshot-restore-btn";
    restoreBtn.textContent = "Restore";
    restoreBtn.addEventListener("click", () => {
      showConfirm(
        "This will close all current windows and restore the saved layout. Continue?",
        () => {
          restoreBtn.textContent = "Restoring…";
          restoreBtn.disabled = true;
          // Fire-and-forget: the popup's window will be closed during restore,
          // so the await will never resolve. That's expected — the background
          // script continues running independently.
          browser.runtime.sendMessage({ action: "restoreSnapshot", snapshotId: snap.id }).catch(() => {
            // Connection will be lost when our window is closed — this is normal
          });
        }
      );
    });
    card.appendChild(restoreBtn);

    container.appendChild(card);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function createPlaceholder() {
  const div = document.createElement("div");
  div.className = "tab-favicon-placeholder";
  return div;
}

function truncate(str, max) {
  if (str.length <= max) return str;
  return str.slice(0, max) + "…";
}

function friendlyContainer(cookieStoreId) {
  // Firefox container IDs look like "firefox-container-1"
  const match = cookieStoreId.match(/firefox-container-(\d+)/);
  return match ? `CTR-${match[1]}` : cookieStoreId.replace("firefox-", "");
}

function formatDate(iso) {
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now - d;
  const diffMin = Math.floor(diffMs / 60000);

  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)}h ago`;
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function showToast(msg, isError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = msg;
  toast.className = `toast visible${isError ? " error" : ""}`;
  setTimeout(() => {
    toast.className = "toast";
  }, 3000);
}

function showConfirm(message, onConfirm) {
  const overlay = document.getElementById("confirm-overlay");
  const msgEl = document.getElementById("confirm-message");
  const okBtn = document.getElementById("confirm-ok");
  const cancelBtn = document.getElementById("confirm-cancel");

  msgEl.textContent = message;
  overlay.classList.add("visible");

  function cleanup() {
    overlay.classList.remove("visible");
    okBtn.removeEventListener("click", handleOk);
    cancelBtn.removeEventListener("click", handleCancel);
  }

  function handleOk() {
    cleanup();
    onConfirm();
  }

  function handleCancel() {
    cleanup();
  }

  okBtn.addEventListener("click", handleOk);
  cancelBtn.addEventListener("click", handleCancel);
}
