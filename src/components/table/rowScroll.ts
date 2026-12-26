import { createEffect, createMemo, onCleanup, onMount } from "solid-js";
import type { Row } from "@tanstack/solid-table";
import { createVirtualizer } from "@tanstack/solid-virtual";

// A longer table keeps only the rows near the visible part in the page.
const VIRTUAL_MIN_ROWS = 200;
const VIRTUAL_OVERSCAN = 15;
// The same value as --table-row-h in styles/tokens.css.
const ROW_HEIGHT = 26;
const HEADER_HEIGHT = ROW_HEIGHT;

interface Options<T> {
  element: () => HTMLElement | undefined;
  rows: () => Row<T>[];
  /** A table with pages has only the rows of one page. */
  hasPages: boolean;
  /** The row that must stay visible. */
  currentKey: () => string | null | undefined;
}

function scrollIntoContainer(container: HTMLElement, row: HTMLElement) {
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  if (top - HEADER_HEIGHT < container.scrollTop) container.scrollTop = top - HEADER_HEIGHT;
  else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight;
}

/** The rows that are in the page, and the scroll to the current row. */
export function createRowScroll<T>({ element, rows, hasPages, currentKey }: Options<T>) {
  const isLong = createMemo(() => !hasPages && rows().length > VIRTUAL_MIN_ROWS);
  const virtualizer = createMemo(() => (isLong() ? createVirtualizer<HTMLElement, HTMLTableRowElement>({
    get count() { return rows().length; },
    getScrollElement: () => element() ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: VIRTUAL_OVERSCAN,
    // The rows start below the header, but the virtualizer does not know the header.
    scrollPaddingEnd: HEADER_HEIGHT,
  }) : undefined));
  const windowed = () => virtualizer()?.getVirtualItems();
  const displayed = createMemo(() => {
    const all = rows();
    return windowed()?.flatMap((item) => all[item.index] ?? []) ?? all;
  });

  const indexOf = (key: string) => rows().findIndex((row) => row.id === key);

  function show(index: number, id: string) {
    const long = virtualizer();
    if (long) return long.scrollToIndex(index);
    const container = element();
    const row = Array.from(container?.querySelectorAll<HTMLElement>("tr[data-row]") ?? []).find((r) => r.dataset.row === id);
    if (container && row) scrollIntoContainer(container, row);
  }

  /** A pane that opens makes the table lower. A row that the user saw before must stay visible. */
  function keepRowVisible(container: HTMLElement, heightBefore: number) {
    const key = currentKey();
    const index = key == null ? -1 : indexOf(key);
    if (key == null || index < 0) return;
    const top = index * ROW_HEIGHT;
    const bottom = HEADER_HEIGHT + top + ROW_HEIGHT;
    if (top < container.scrollTop || bottom > container.scrollTop + heightBefore) return;
    // The virtualizer reads its new size in the same step, so the scroll must come after it.
    requestAnimationFrame(() => show(index, key));
  }

  onMount(() => {
    const container = element();
    if (!container || typeof ResizeObserver === "undefined") return;
    let height = container.clientHeight;
    const observer = new ResizeObserver(() => {
      const before = height;
      height = container.clientHeight;
      // A hidden tab has no height.
      if (height > 0 && height < before) keepRowVisible(container, before);
    });
    observer.observe(container);
    onCleanup(() => observer.disconnect());
  });

  let shownKey: string | null | undefined;
  createEffect(() => {
    const key = currentKey();
    if (key === shownKey) return;
    const index = key == null ? -1 : indexOf(key);
    // The row of a link can come later. A refresh must not scroll back to a row that the user saw.
    if (key != null && index < 0) return;
    shownKey = key;
    if (key != null) requestAnimationFrame(() => show(index, key));
  });

  return {
    displayed,
    spaceAbove: () => windowed()?.[0]?.start ?? 0,
    spaceBelow: () => (virtualizer()?.getTotalSize() ?? 0) - (windowed()?.at(-1)?.end ?? 0),
    rowsPerPage: () => Math.max(Math.floor(((element()?.clientHeight ?? 0) - HEADER_HEIGHT) / ROW_HEIGHT), 1),
  };
}
