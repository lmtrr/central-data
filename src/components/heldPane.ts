import { batch, createSignal, onCleanup } from "solid-js";

/** The time in which a second click makes a double-click. */
export const DOUBLE_CLICK_MS = 400;

/**
 * The state of a pane that a selection opens. A click on a row that a double-click opens keeps a closed pane closed for
 * a moment. Without this, the table moves after the first click, and the second click is not on the row.
 */
export function createHeldPane(hasSelection: () => boolean) {
  const [held, setHeld] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isOpen = () => hasSelection() && !held();

  function select(waits: boolean, apply: () => void) {
    clearTimeout(timer);
    const hold = waits && !isOpen();
    batch(() => {
      setHeld(hold);
      apply();
    });
    if (hold) timer = setTimeout(() => setHeld(false), DOUBLE_CLICK_MS);
  }

  onCleanup(() => clearTimeout(timer));
  return { isOpen, select };
}
