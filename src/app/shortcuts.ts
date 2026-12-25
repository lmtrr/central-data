import { setPaletteOpen } from "../components/CommandPalette";
import { showShortcuts } from "../components/ShortcutsDialog";
import { setFallbackMenu } from "../contextmenu";
import { requestFind } from "../find";
import { stepUiScale } from "../appearance";
import { isMac } from "../keys";
import { requestRefresh } from "../refresh";
import { toggleSidebar } from "../sidebar";
import { state } from "../store";
import { activateTab, closeTab, navBack, navForward, openSettingsTab, reopenTab } from "../tabs";

const READ_ONLY_TEXT = ".console-text, .result-text, .failure-reason pre, .sql-plan, .text-diff";

function closeOverlays() {
  setPaletteOpen(false);
  setFallbackMenu(null);
}

/** The browser selects the labels of the full window, so select only the text view with the cursor. */
function selectAllText(e: KeyboardEvent) {
  if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
  e.preventDefault();
  const selection = getSelection();
  const anchor = selection?.anchorNode;
  const textView = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest(READ_ONLY_TEXT);
  if (textView) selection!.selectAllChildren(textView);
}

export function onShortcut(e: KeyboardEvent) {
  // An editor that handled the key marks the event. On a Mac, Control has the cursor keys of a text field.
  if (e.defaultPrevented || !(e.metaKey || (e.ctrlKey && !isMac))) return;
  const key = e.key.toLowerCase();
  if (key === "k") { e.preventDefault(); setPaletteOpen(true); return; }
  if (key === "f" && !e.shiftKey && !e.altKey) { e.preventDefault(); closeOverlays(); requestFind(state.activeTab); return; }
  if (key === "a" && !e.shiftKey && !e.altKey) { selectAllText(e); return; }
  if (key === "/") { e.preventDefault(); closeOverlays(); showShortcuts(); return; }
  if (key === ",") { e.preventDefault(); openSettingsTab(); return; }
  if (key === "=" || key === "+") { e.preventDefault(); stepUiScale(1); return; }
  if (key === "-") { e.preventDefault(); stepUiScale(-1); return; }
  if (key === "0") { e.preventDefault(); stepUiScale(0); return; }
  if (key === "b") { e.preventDefault(); toggleSidebar(); return; }
  if (key === "w") { e.preventDefault(); if (state.activeTab) closeTab(state.activeTab); return; }
  if (key === "t" && e.shiftKey) { e.preventDefault(); reopenTab(); return; }
  if (key === "r") { e.preventDefault(); if (state.activeTab) requestRefresh(state.activeTab); return; }
  if (e.key === "[") { e.preventDefault(); navBack(); return; }
  if (e.key === "]") { e.preventDefault(); navForward(); return; }
  const n = Number(e.key);
  if (n >= 1 && n <= 9) {
    const tab = state.tabs[n - 1];
    if (tab) { e.preventDefault(); activateTab(tab.key); }
  }
}
