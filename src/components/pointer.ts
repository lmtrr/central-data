/** The browser also sends mouse events when a list scrolls below a pointer that does not move. */
export const pointerMoved = (e: MouseEvent) => e.movementX !== 0 || e.movementY !== 0;

const LEFT_BUTTON = 0;

interface PointerDrag {
  onMove(e: PointerEvent): void;
  onEnd(): void;
}

/** Follows the pointer from a press on an element to the release. */
export function followPointer(press: PointerEvent & { currentTarget: HTMLElement }, drag: PointerDrag): void {
  if (press.button !== LEFT_BUTTON) return;
  press.preventDefault();
  const element = press.currentTarget;
  const listeners = new AbortController();
  const { signal } = listeners;
  const end = () => {
    listeners.abort();
    drag.onEnd();
  };
  // The capture keeps the drag when the pointer is above an HTML output, which is a different document.
  element.setPointerCapture(press.pointerId);
  element.addEventListener("pointermove", drag.onMove, { signal });
  // The browser also releases the capture after a cancel.
  element.addEventListener("lostpointercapture", end, { signal });
}
