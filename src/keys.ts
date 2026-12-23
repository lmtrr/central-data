export const isMac = /mac/i.test(navigator.platform);

/**
 * Keeps the keys of a field away from the shortcuts around it.
 * Close Tab goes on, because the menu of macOS closes the window when the page does not take it.
 */
export function keepKeys(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w") return;
  e.stopPropagation();
}
