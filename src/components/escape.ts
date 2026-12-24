import { onCleanup, onMount } from "solid-js";
import { isComposingKey } from "../composition";

const LAYERS = '.popup, .palette, [role="dialog"], [role="menu"]';

/** The tabs of the app stay in the page, also with an open layer, when a different tab is shown. */
function isShown(element: Element | null | undefined): boolean {
  for (let node = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
  }
  return true;
}

/**
 * Closes an open layer with Escape, also when the focus is not in it: a click on a button gives no focus on macOS.
 * The key does not reach what is below the layer.
 */
export function closeOnEscape(layer: () => HTMLElement | undefined, close: () => void): void {
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || isComposingKey(e) || !isShown(layer())) return;
    const focused = e.target instanceof Element ? e.target.closest(LAYERS) : null;
    // A different layer with the focus is above this one.
    if (focused && !focused.contains(layer() ?? null)) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }
  onMount(() => window.addEventListener("keydown", onKeyDown, true));
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
}
