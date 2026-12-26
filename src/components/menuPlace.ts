import { onCleanup, onMount } from "solid-js";

const GAP = 2;

/** The window position of a menu, and the button that opened it. */
export interface MenuPlace {
  x: number;
  y: number;
  opener?: HTMLElement;
}

export function placeBelow(opener: HTMLElement): MenuPlace {
  const { left, bottom } = opener.getBoundingClientRect();
  return { x: left, y: bottom + GAP, opener };
}

/** Closes a menu when the user presses the mouse outside its element, or clicks its opener again. */
export function closeOnOutsideClick(menuSelector: string, opener: () => HTMLElement | undefined, close: () => void): void {
  const isOnOpener = (e: MouseEvent) => !!opener()?.contains(e.target as Node);

  function outside(e: MouseEvent) {
    if (!isOnOpener(e) && !(e.target as Element).closest(menuSelector)) close();
  }

  // Without this, the button would open its menu again.
  function closeFromOpener(e: MouseEvent) {
    if (!isOnOpener(e)) return;
    e.stopPropagation();
    close();
  }

  onMount(() => {
    window.addEventListener("mousedown", outside);
    window.addEventListener("click", closeFromOpener, true);
  });
  onCleanup(() => {
    window.removeEventListener("mousedown", outside);
    window.removeEventListener("click", closeFromOpener, true);
  });
}
