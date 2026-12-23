import { createSignal, onCleanup } from "solid-js";

interface Props {
  // The direction of the line that the user drags.
  orientation: "horizontal" | "vertical";
  label: string;
  value: number;
  valueText?: string;
  min: number;
  max: number;
  step: number;
  /** Reads the size on the screen when a change starts. */
  measure: () => { value: number; pxPerUnit: number };
  /** Shows a size that is not saved. Without a size, the saved size shows again. */
  preview: (value: number | undefined) => void;
  save: (value: number) => void;
  onReset?: () => void;
}

const KEY_SAVE_DELAY_MS = 500;
// A click can move the pointer a little. That must not change the size.
const DRAG_THRESHOLD_PX = 3;
const KEY_DIRECTIONS: Record<Props["orientation"], Record<string, number>> = {
  horizontal: { ArrowUp: -1, ArrowDown: 1 },
  vertical: { ArrowLeft: -1, ArrowRight: 1 },
};

export default function ResizeHandle(props: Props) {
  const [dragging, setDragging] = createSignal(false);
  let start = { position: 0, value: 0, pxPerUnit: 1 };
  let limit = 0;
  let pending: number | undefined;
  let keyTimer: ReturnType<typeof setTimeout> | undefined;

  const position = (e: PointerEvent) => props.orientation === "vertical" ? e.clientX : e.clientY;

  // A size that is already above the maximum must not jump down to it.
  const maxFor = (value: number) => Math.max(props.max, value);

  function measure() {
    const size = props.measure();
    limit = maxFor(size.value);
    return size;
  }

  function show(value: number) {
    pending = Math.min(limit, Math.max(props.min, Math.round(value)));
    props.preview(pending);
  }

  function stop() {
    clearTimeout(keyTimer);
    window.removeEventListener("keydown", cancelWithEscape, true);
    setDragging(false);
  }

  function finish() {
    stop();
    if (pending === undefined) return;
    // Save first. The saved size must be in place before the preview goes away.
    props.save(pending);
    pending = undefined;
    props.preview(undefined);
  }

  function cancel() {
    stop();
    pending = undefined;
    props.preview(undefined);
  }

  function cancelWithEscape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }

  function onPointerDown(e: PointerEvent & { currentTarget: HTMLElement }) {
    if (e.button !== 0) return;
    e.preventDefault();
    finish();
    // The capture keeps the drag when the pointer is above an HTML output, which is a different document.
    e.currentTarget.setPointerCapture(e.pointerId);
    start = { position: position(e), ...measure() };
    window.addEventListener("keydown", cancelWithEscape, true);
    setDragging(true);
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging()) return;
    const distance = position(e) - start.position;
    if (pending === undefined && Math.abs(distance) < DRAG_THRESHOLD_PX) return;
    show(start.value + distance / start.pxPerUnit);
  }

  function onKeyDown(e: KeyboardEvent) {
    const direction = KEY_DIRECTIONS[props.orientation][e.key];
    if (!direction || dragging() || e.metaKey || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    show((pending ?? measure().value) + direction * props.step);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(finish, KEY_SAVE_DELAY_MS);
  }

  function reset() {
    cancel();
    props.onReset?.();
  }

  onCleanup(() => {
    if (dragging()) cancel();
    else finish();
  });

  return (
    <div
      class={`resize-handle ${props.orientation}`}
      classList={{ dragging: dragging() }}
      role="separator"
      aria-label={props.label}
      aria-orientation={props.orientation}
      aria-valuenow={props.value}
      aria-valuetext={props.valueText}
      aria-valuemin={props.min}
      aria-valuemax={maxFor(props.value)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => { if (dragging()) finish(); }}
      onPointerCancel={() => { if (dragging()) cancel(); }}
      on:lostpointercapture={() => { if (dragging()) cancel(); }}
      onDblClick={reset}
      onKeyDown={onKeyDown}
    />
  );
}
