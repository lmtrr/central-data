import { createSignal, onCleanup } from "solid-js";
import { state } from "../store";
import { moveTab } from "../tabs";

const DRAG_THRESHOLD_PX = 4;
const LEFT_BUTTON = 0;
const LEFT_BUTTON_HELD = 1;

interface Press {
  key: string;
  element: HTMLElement;
  startX: number;
  startIndex: number;
}

/** Moves a tab and keeps it visible, with its focus. */
export function moveTabElement(element: HTMLElement, key: string, toIndex: number): void {
  const hadFocus = document.activeElement === element;
  moveTab(key, toIndex);
  // An element loses its focus when it moves in the DOM.
  if (hadFocus) element.focus({ preventScroll: true });
  element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function middleOf(element: Element): number {
  const { left, width } = element.getBoundingClientRect();
  return left + width / 2;
}

// After a swap, the middle of the neighbor is on the other side of the pointer, so the tabs do not swap back at once.
function indexAt(dragged: HTMLElement, x: number): number {
  const tabs = Array.from(dragged.parentElement?.querySelectorAll(".tab-pill") ?? []);
  return tabs.filter((tab) => tab !== dragged && middleOf(tab) < x).length;
}

// The webview gives its drag events to the native file drop, so this drag uses the mouse events.
export function createTabDrag() {
  const [draggedKey, setDraggedKey] = createSignal<string | null>(null);
  let press: Press | null = null;
  let clickIsPartOfDrag = false;

  function stop() {
    press = null;
    setDraggedKey(null);
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("keydown", onKey, true);
  }

  function onMove(e: MouseEvent) {
    if (!press) return;
    // A release above an HTML output, which is a different document, sends no event to this window.
    if ((e.buttons & LEFT_BUTTON_HELD) === 0) { stop(); return; }
    if (draggedKey() === null && Math.abs(e.clientX - press.startX) < DRAG_THRESHOLD_PX) return;
    setDraggedKey(press.key);
    const index = indexAt(press.element, e.clientX);
    if (state.tabs[index]?.key !== press.key) moveTabElement(press.element, press.key, index);
  }

  // The click that follows the release of the button does not activate a tab.
  function ignoreNextClick() {
    clickIsPartOfDrag = true;
    setTimeout(() => { clickIsPartOfDrag = false; }, 0);
  }

  function onUp() {
    const hasMoved = press !== null && state.tabs[press.startIndex]?.key !== press.key;
    if (hasMoved) ignoreNextClick();
    stop();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !press || draggedKey() === null) return;
    e.stopPropagation();
    moveTabElement(press.element, press.key, press.startIndex);
    // The button is still down after a canceled drag.
    window.addEventListener("mouseup", ignoreNextClick, { once: true });
    stop();
  }

  function start(e: MouseEvent, key: string) {
    // On macOS, a click with Control opens the menu.
    if (e.button !== LEFT_BUTTON || e.ctrlKey) return;
    press = {
      key,
      element: e.currentTarget as HTMLElement,
      startX: e.clientX,
      startIndex: state.tabs.findIndex((tab) => tab.key === key),
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
  }

  onCleanup(() => {
    stop();
    window.removeEventListener("mouseup", ignoreNextClick);
  });

  return { draggedKey, start, clickIsPartOfDrag: () => clickIsPartOfDrag };
}
