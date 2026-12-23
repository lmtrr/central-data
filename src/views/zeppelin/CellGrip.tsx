import { onCleanup } from "solid-js";
import GripVertical from "lucide-solid/icons/grip-vertical";

export interface CellLayout {
  ids: () => string[];
  /** The element of a cell. A cell far from the visible part has none. */
  element: (id: string) => HTMLElement | undefined;
  /** Tells if another cell can stand beside this cell in one row. */
  beside: (id: string) => boolean;
  scroller: () => HTMLElement | undefined;
}

interface Props {
  cellId: string;
  layout: CellLayout;
  /** Shows the index before which the cell goes. Without an index, no mark shows. */
  showTarget: (index: number | undefined) => void;
  move: (delta: number) => void;
}

interface Point { x: number; y: number }

const LEFT_BUTTON = 0;
const ICON_SIZE = 14;
// A click can move the pointer a little. That must not move the cell.
const DRAG_THRESHOLD_PX = 4;
const SCROLL_EDGE_PX = 48;
const SCROLL_STEP_PX = 10;

function distanceTo(rect: DOMRect, { x, y }: Point): number {
  const dx = Math.max(rect.left - x, 0, x - rect.right);
  const dy = Math.max(rect.top - y, 0, y - rect.bottom);
  return Math.hypot(dx, dy);
}

function nearestIndex(layout: CellLayout, point: Point): number | undefined {
  let nearest: { index: number; rect: DOMRect; distance: number; id: string } | undefined;
  for (const [index, id] of layout.ids().entries()) {
    const rect = layout.element(id)?.getBoundingClientRect();
    if (!rect) continue;
    const distance = distanceTo(rect, point);
    if (!nearest || distance < nearest.distance) nearest = { index, rect, distance, id };
  }
  if (!nearest) return undefined;
  const { index, rect, id } = nearest;
  const after = layout.beside(id) ? point.x > rect.left + rect.width / 2 : point.y > rect.top + rect.height / 2;
  return index + Number(after);
}

function isBeside(scroller: HTMLElement | undefined, { x }: Point): boolean {
  if (!scroller) return false;
  const { left, right } = scroller.getBoundingClientRect();
  return x < left || x > right;
}

function scrollDirection(scroller: HTMLElement, { y }: Point): number {
  const { top, bottom } = scroller.getBoundingClientRect();
  if (y < top + SCROLL_EDGE_PX) return -1;
  return Number(y > bottom - SCROLL_EDGE_PX);
}

// The webview gives its drag events to the native file drop, so this drag uses the pointer events.
export default function CellGrip(props: Props) {
  let start: Point | undefined;
  let pointer: Point | undefined;
  let frame: number | undefined;

  function target(point: Point): number | undefined {
    if (isBeside(props.layout.scroller(), point)) return undefined;
    const from = props.layout.ids().indexOf(props.cellId);
    const index = nearestIndex(props.layout, point);
    const staysInPlace = index === from || index === from + 1;
    return from < 0 || staysInPlace ? undefined : index;
  }

  function stop() {
    if (!start) return;
    start = undefined;
    pointer = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    window.removeEventListener("keydown", cancelWithEscape, true);
    props.showTarget(undefined);
  }

  function cancelWithEscape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    stop();
  }

  function scrollNearEdge() {
    frame = undefined;
    const scroller = props.layout.scroller();
    if (!pointer || !scroller) return;
    const previous = scroller.scrollTop;
    scroller.scrollTop += scrollDirection(scroller, pointer) * SCROLL_STEP_PX;
    if (scroller.scrollTop === previous) return;
    props.showTarget(target(pointer));
    frame = requestAnimationFrame(scrollNearEdge);
  }

  function onPointerDown(e: PointerEvent & { currentTarget: HTMLElement }) {
    // On macOS, a click with Control opens the menu.
    if (e.button !== LEFT_BUTTON || e.ctrlKey) return;
    e.preventDefault();
    stop();
    // The capture keeps the drag when the pointer is above an HTML output, which is a different document.
    e.currentTarget.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
    window.addEventListener("keydown", cancelWithEscape, true);
  }

  function onPointerMove(e: PointerEvent) {
    if (!start) return;
    if (!pointer && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
    pointer = { x: e.clientX, y: e.clientY };
    props.showTarget(target(pointer));
    frame ??= requestAnimationFrame(scrollNearEdge);
  }

  function onPointerUp(e: PointerEvent) {
    // The server can change the cells after the last move, so the release finds the place again.
    const index = pointer && target({ x: e.clientX, y: e.clientY });
    stop();
    if (index === undefined) return;
    const from = props.layout.ids().indexOf(props.cellId);
    const to = index - Number(index > from);
    props.move(to - from);
  }

  onCleanup(stop);

  return (
    <span
      class="cell-grip"
      title="Drag to move cell"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={stop}
      on:lostpointercapture={stop}
    >
      <GripVertical size={ICON_SIZE} />
    </span>
  );
}
