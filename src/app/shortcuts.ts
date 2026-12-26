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

const MODIFIER_KEYS: Record<string, (() => void) | undefined> = {
  k: () => setPaletteOpen(true),
  "/": () => { closeOverlays(); showShortcuts(); },
  ",": openSettingsTab,
  "=": () => stepUiScale(1),
  "+": () => stepUiScale(1),
  "-": () => stepUiScale(-1),
  0: () => stepUiScale(0),
  b: toggleSidebar,
  w: () => { if (state.activeTab) closeTab(state.activeTab); },
  r: () => { if (state.activeTab) requestRefresh(state.activeTab); },
  "[": navBack,
  "]": navForward,
};
const FIRST_TO_NINTH = /^[1-9]$/;

function shortcutAction(e: KeyboardEvent): (() => void) | undefined {
  const key = e.key.toLowerCase();
  if (FIRST_TO_NINTH.test(key)) {
    const tab = state.tabs[Number(key) - 1];
    return tab && (() => activateTab(tab.key));
  }
  if (key === "t" && e.shiftKey) return reopenTab;
  if (key === "f" && !e.shiftKey && !e.altKey) return () => { closeOverlays(); requestFind(state.activeTab); };
  return MODIFIER_KEYS[key];
}

export function onShortcut(e: KeyboardEvent) {
  // An editor that handled the key marks the event. On a Mac, Control has the cursor keys of a text field.
  if (e.defaultPrevented || !(e.metaKey || (e.ctrlKey && !isMac))) return;
  if (e.key.toLowerCase() === "a" && !e.shiftKey && !e.altKey) { selectAllText(e); return; }
  const action = shortcutAction(e);
  if (!action) return;
  e.preventDefault();
  action();
}
