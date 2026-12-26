import { setPaletteOpen } from "../components/CommandPalette";
import type { MenuItem } from "../components/PopupMenu";
import { moveTabElement } from "../components/tabDrag";
import { requestAddConnection } from "../addConnection";
import { copyOrReport } from "../clipboard";
import { openContextMenu } from "../contextmenu";
import { requestRefresh } from "../refresh";
import { toggleSidebar } from "../sidebar";
import type { OpenTab } from "../openTab";
import { state } from "../store";
import { closeAllTabs, closeOtherTabs, closeTab, closeTabsToRight, openSettingsTab, reopenTab } from "../tabs";

/** The menu of a place that has no menu of its own. */
export function openGeneralMenu(e: MouseEvent) {
  if (e.defaultPrevented) return;
  const el = e.target as HTMLElement;
  if (el.closest("input, textarea, [contenteditable], .cm-editor")) return;
  if (import.meta.env.DEV && e.altKey) return;
  const items: MenuItem[] = [];
  const selection = window.getSelection()?.toString().trim();
  if (selection) items.push({ label: "Copy", accelerator: "CmdOrCtrl+C", onClick: () => copyOrReport(selection) });
  const block = el.closest("pre")?.textContent;
  if (block) items.push({ label: "Copy Shown Text", onClick: () => copyOrReport(block) });
  if (items.length > 0) items.push({ label: "", separator: true });
  if (el.closest(".titlebar, .rail")) {
    items.push(
      { label: "Add Connection…", onClick: () => requestAddConnection() },
      { label: "Search…", accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen(true) },
      { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", onClick: toggleSidebar },
      { label: "", separator: true },
      { label: "Settings…", accelerator: "CmdOrCtrl+,", onClick: openSettingsTab },
    );
  } else {
    const key = state.activeTab;
    if (key) {
      items.push(
        { label: "Refresh", accelerator: "CmdOrCtrl+R", onClick: () => requestRefresh(key) },
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", onClick: () => closeTab(key) },
        { label: "", separator: true },
      );
    }
    items.push(
      { label: "Search…", accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen(true) },
      { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", onClick: toggleSidebar },
    );
  }
  openContextMenu(e, items);
}

export function tabMenuItems(tab: OpenTab, element: HTMLElement): MenuItem[] {
  const index = state.tabs.findIndex((t) => t.key === tab.key);
  return [
    { label: "Close", accelerator: "CmdOrCtrl+W", onClick: () => closeTab(tab.key) },
    { label: "Close Others", onClick: () => closeOtherTabs(tab.key) },
    { label: "Close Tabs to the Right",
      disabled: index < 0 || index === state.tabs.length - 1,
      onClick: () => closeTabsToRight(tab.key) },
    { label: "", separator: true },
    { label: "Move Left", disabled: index <= 0, onClick: () => moveTabElement(element, tab.key, index - 1) },
    { label: "Move Right",
      disabled: index < 0 || index === state.tabs.length - 1,
      onClick: () => moveTabElement(element, tab.key, index + 1) },
    { label: "", separator: true },
    { label: "Close All", onClick: closeAllTabs },
    { label: "Reopen Closed Tab", accelerator: "Shift+CmdOrCtrl+T", onClick: reopenTab },
  ];
}
