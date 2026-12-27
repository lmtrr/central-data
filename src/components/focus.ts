import { onCleanup } from "solid-js";

/** When the component closes, the element that has the focus now gets it again. Call it before the component takes the focus. */
export function returnFocusOnClose(): void {
  const previous = document.activeElement;
  onCleanup(() => {
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  });
}
