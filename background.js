browser.browserAction.onClicked.addListener(async (activeTab) => {
  try {
    const currentWindowId = activeTab.windowId;

    // Get all windows
    const allWindows = await browser.windows.getAll({ populate: true });

    // Collect tabs from other windows (preserve their order)
    const tabsToMove = [];
    const windowsToClose = [];

    for (const win of allWindows) {
      if (win.id === currentWindowId) continue;

      // Skip non-normal windows (popups, devtools, etc.)
      if (win.type !== "normal") continue;

      for (const tab of win.tabs) {
        tabsToMove.push(tab.id);
      }
      windowsToClose.push(win.id);
    }

    if (tabsToMove.length === 0) {
      console.log("Consolidate Tabs: No other tabs to move.");
      return;
    }

    // Move all collected tabs to the end of the current window
    await browser.tabs.move(tabsToMove, {
      windowId: currentWindowId,
      index: -1
    });

    // Close the now-empty windows
    for (const winId of windowsToClose) {
      await browser.windows.remove(winId);
    }

    console.log(`Consolidate Tabs: Moved ${tabsToMove.length} tab(s), closed ${windowsToClose.length} window(s).`);
  } catch (err) {
    console.error("Consolidate Tabs error:", err);
  }
});
