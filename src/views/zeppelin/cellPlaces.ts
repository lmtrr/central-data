import { createSignal, onCleanup } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";
import { columnWidth, FULL_WIDTH_COLUMNS } from "../../zeppelin/cellConfig";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { CellLayout } from "./CellGrip";
import type { Notebook } from "./notebook";

const PREFETCH_MARGIN = "1200px 0px";
// In a view that is not wider than this, each cell has the full width.
const NARROW_VIEW_PX = 700;
const LAYOUT_SETTLE_MS = 1500;
const TEXT_FIELDS = "input, textarea, [contenteditable]";

/** The elements and the editors of the cells, the selected cell, and the scroll position. */
export function createCellPlaces(notebook: Notebook, isOpen: (cell: ZeppelinParagraph) => boolean) {
  const { cells, ids, cell: cellById, isDisposed } = notebook;
  const [selected, setSelected] = createSignal<string | null>(null);
  const handles = new Map<string, EditorHandle>();
  const blockEls = new Map<string, HTMLDivElement>();
  const mountCells = new Map<string, () => void>();
  const recycle = new WeakMap<Element, (height: number) => void>();
  let scroller: HTMLDivElement | undefined;
  let pendingFocus: { pid: string; isWanted: () => boolean } | null = null;

  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.target.isConnected) continue;
      if (entry.isIntersecting) mountCells.get((entry.target as HTMLElement).dataset.cell!)?.();
      else if (entry.boundingClientRect.height) recycle.get(entry.target)?.(entry.boundingClientRect.height);
    }
  }, { rootMargin: PREFETCH_MARGIN });

  // A container query needs layout containment in older WebKit. Then the completion list of an editor is cut off.
  const [narrow, setNarrow] = createSignal(false);
  const widthObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(([entry]) => {
    const { width } = entry.contentRect;
    // A hidden tab has no width.
    if (width) setNarrow(width <= NARROW_VIEW_PX);
  });

  onCleanup(() => {
    observer?.disconnect();
    widthObserver?.disconnect();
  });

  const layout: CellLayout = {
    ids,
    element: pid => blockEls.get(pid),
    beside: pid => !narrow() && columnWidth(cellById(pid)?.config) < FULL_WIDTH_COLUMNS,
    scroller: () => scroller,
  };

  function registerEditor(pid: string, handle: EditorHandle | null) {
    if (!handle) {
      handles.delete(pid);
      return;
    }
    handles.set(pid, handle);
    if (pendingFocus?.pid !== pid) return;
    const { isWanted } = pendingFocus;
    pendingFocus = null;
    if (isWanted()) void handle.focus("end");
  }

  /** Call this before the request for a new cell. The user can go to a different text field before the cell exists. */
  function prepareFocus() {
    const atStart = document.activeElement;
    const isWanted = () => document.activeElement === atStart || !document.activeElement?.matches(TEXT_FIELDS);
    return (pid: string) => focusNew(pid, isWanted);
  }

  function focusNew(pid: string, isWanted: () => boolean) {
    pendingFocus = { pid, isWanted };
    if (!cellById(pid)) return;
    mountCells.get(pid)?.();
    const handle = handles.get(pid);
    if (pendingFocus && handle) registerEditor(pid, handle);
  }

  /** An element loses the focus when a new order of the cells moves it in the page. */
  function keepFocus(change: () => void) {
    const focused = document.activeElement;
    const activeEditor = [...handles.values()].find(handle => handle.isActive());
    change();
    if (document.activeElement !== document.body) return;
    if (activeEditor) return activeEditor.refocus();
    if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
  }

  function scrollTo(pid: string) {
    const el = blockEls.get(pid);
    if (!el || !scroller) return;
    const top = el.offsetTop - scroller.scrollTop;
    const view = scroller.clientHeight;
    const visible = top >= 0 && (el.offsetHeight > view ? top < view / 2 : top + el.offsetHeight <= view);
    if (visible) return;
    scroller.scrollTop = Math.max(0, el.offsetTop - view / 3);
  }

  function select(pid: string) {
    mountCells.get(pid)?.();
    setSelected(pid);
    scrollTo(pid);
  }

  /** A cell gets its real height only near the visible part, so the cells above the target can still move it. */
  function follow(id: string) {
    const end = performance.now() + LAYOUT_SETTLE_MS;
    const userActs = new AbortController();
    for (const event of ["wheel", "pointerdown", "keydown"]) {
      scroller?.addEventListener(event, () => userActs.abort(), { passive: true, signal: userActs.signal });
    }
    const step = () => {
      if (isDisposed() || userActs.signal.aborted) return;
      if (selected() !== id || performance.now() > end) return userActs.abort();
      scrollTo(id);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function moveSelection(delta: number, focus: "editor" | "block" | "none") {
    const ps = cells();
    if (ps.length === 0) return;
    const i = ids().indexOf(selected() ?? "");
    const next = ps[Math.min(ps.length - 1, Math.max(0, (i === -1 ? 0 : i) + delta))];
    select(next.id);
    if (focus === "editor" && isOpen(next)) void handles.get(next.id)?.focus(delta > 0 ? "start" : "end");
    else if (focus !== "none") blockEls.get(next.id)?.focus();
  }

  function leaveEditor(pid: string, direction: -1 | 1): boolean {
    const ps = cells();
    let i = ps.findIndex((p) => p.id === pid) + direction;
    while (i >= 0 && i < ps.length && !isOpen(ps[i])) i += direction;
    const next = ps[i];
    if (!next) return false;
    mountCells.get(next.id)?.();
    setSelected(next.id);
    void handles.get(next.id)?.focus(direction > 0 ? "start" : "end");
    return true;
  }

  function focusBlock(pid: string) {
    setSelected(pid);
    blockEls.get(pid)?.focus();
  }

  /** Call this in the ref of the element. The element is released with its cell. */
  function setBlock(pid: string, el: HTMLDivElement) {
    blockEls.set(pid, el);
    onCleanup(() => blockEls.delete(pid));
  }

  /** Calls `leave` with the height when the element is far from the visible part. */
  function watch(el: HTMLElement, leave?: (height: number) => void) {
    observer?.observe(el);
    if (leave) recycle.set(el, leave);
    onCleanup(() => {
      observer?.unobserve(el);
      recycle.delete(el);
    });
  }

  function setMount(pid: string, mount: () => void) {
    mountCells.set(pid, mount);
    onCleanup(() => mountCells.delete(pid));
  }

  function setScroller(el: HTMLDivElement) {
    scroller = el;
    widthObserver?.observe(el);
  }

  return {
    selected, setSelected, select, follow, moveSelection, focusBlock,
    handles, registerEditor, leaveEditor, prepareFocus, keepFocus,
    /** The cell must show its editor now. */
    needsEditor: (pid: string) => !observer || pid === pendingFocus?.pid,
    narrow, layout, setBlock, setMount, setScroller, watch,
  };
}
