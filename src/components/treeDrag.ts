import { createSignal, onCleanup } from "solid-js";

export interface DragItem {
  kind: "conn" | "group";
  id: string;
  name: string;
}

export interface TreeDrag extends DragItem {
  x: number;
  y: number;
  // The group that gets the item. null is the top level. undefined means: no drop here.
  target: string | null | undefined;
}

interface Options {
  isValidTarget: (item: DragItem, target: string | null) => boolean;
  onDrop: (item: DragItem, target: string | null) => void;
  // The pointer stayed on a group. Finder opens a folder in this case.
  onRestOnGroup: (groupId: string) => void;
}

const DRAG_THRESHOLD_PX = 4;
const SPRING_OPEN_MS = 700;
const LEFT_BUTTON = 0;
const LEFT_BUTTON_HELD = 1;

// The place in the tree at a point: a group id, null for the top level, undefined outside the tree.
function placeAt(x: number, y: number): string | null | undefined {
  const el = document.elementFromPoint(x, y);
  let row = el?.closest<HTMLElement>(".tree-item") ?? null;
  // A row below a connection (a note, an application) is in the place of that connection.
  while (row && row.dataset.container === undefined) row = row.previousElementSibling as HTMLElement | null;
  if (row) return row.dataset.groupId ?? (row.dataset.container || null);
  return el?.closest(".tree") ? null : undefined;
}

// The webview gives its drag events to the native file drop, so this drag uses the mouse events.
export function createTreeDrag(options: Options) {
  const [drag, setDrag] = createSignal<TreeDrag | null>(null);
  let pending: (DragItem & { startX: number; startY: number }) | null = null;
  let clickIsPartOfDrag = false;
  let springGroup: string | null = null;
  let springTimer: ReturnType<typeof setTimeout> | undefined;

  function rest(target: string | null | undefined) {
    const group = typeof target === "string" ? target : null;
    if (group === springGroup) return;
    clearTimeout(springTimer);
    springGroup = group;
    if (group !== null) springTimer = setTimeout(() => options.onRestOnGroup(group), SPRING_OPEN_MS);
  }

  function stop() {
    pending = null;
    rest(undefined);
    setDrag(null);
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("keydown", onKey, true);
  }

  function onMove(e: MouseEvent) {
    if (!pending) return;
    // A release above an HTML output, which is a different document, sends no event to this window.
    if ((e.buttons & LEFT_BUTTON_HELD) === 0) { stop(); return; }
    const distance = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
    if (!drag() && distance < DRAG_THRESHOLD_PX) return;
    const { startX: _x, startY: _y, ...item } = pending;
    const place = placeAt(e.clientX, e.clientY);
    const target = place !== undefined && options.isValidTarget(item, place) ? place : undefined;
    rest(target);
    setDrag({ ...item, x: e.clientX, y: e.clientY, target });
  }

  // The click that follows the release of the button does not open the row.
  function ignoreNextClick() {
    clickIsPartOfDrag = true;
    setTimeout(() => { clickIsPartOfDrag = false; }, 0);
  }

  function onUp() {
    const current = drag();
    stop();
    if (!current) return;
    ignoreNextClick();
    if (current.target !== undefined) options.onDrop(current, current.target);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    // The button is still down after a canceled drag.
    if (drag()) window.addEventListener("mouseup", ignoreNextClick, { once: true });
    stop();
  }

  function start(e: MouseEvent, item: DragItem) {
    // On macOS, a click with Control opens the menu.
    if (e.button !== LEFT_BUTTON || e.ctrlKey) return;
    if ((e.target as HTMLElement).closest("input, .tree-chev:not(:empty)")) return;
    pending = { ...item, startX: e.clientX, startY: e.clientY };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
  }

  onCleanup(stop);

  return { drag, start, clickIsPartOfDrag: () => clickIsPartOfDrag };
}
