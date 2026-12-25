import { createEffect, createMemo, createSignal, on } from "solid-js";
import { copyOrReport } from "../../clipboard";
import { tsvLine, type Col } from "./columns";

interface Point { row: number; col: number }

interface Options<T> {
  /** The displayed rows, from the first row of the page. */
  rows: () => { original: T }[];
  columns: () => Col<T>[];
}

const LEFT_BUTTON = 0;
const LEFT_BUTTON_HELD = 1;
const FIRST_CELL: Point = { row: 0, col: 0 };
const STEPS: Partial<Record<string, Point>> = {
  ArrowUp: { row: -1, col: 0 }, ArrowDown: { row: 1, col: 0 }, ArrowLeft: { row: 0, col: -1 }, ArrowRight: { row: 0, col: 1 },
};

const isBetween = (value: number, a: number, b: number) => value >= Math.min(a, b) && value <= Math.max(a, b);
const cellOf = (e: MouseEvent) => (e.target as HTMLElement).closest("td");

/** The rectangle of cells that the user marks in a result, as in a spreadsheet. */
export function createCellRange<T>({ rows, columns }: Options<T>) {
  const [range, setRange] = createSignal<{ start: Point; end: Point }>();
  const clear = () => setRange(undefined);
  createEffect(on([rows, columns], clear));

  const markedColumns = createMemo(() => {
    const r = range();
    return r ? columns().filter((_, col) => isBetween(col, r.start.col, r.end.col)) : [];
  });
  const cells = createMemo(() => {
    const r = range();
    if (!r) return [];
    const marked = rows().slice(Math.min(r.start.row, r.end.row), Math.max(r.start.row, r.end.row) + 1);
    return marked.map((row) => markedColumns().map((col) => String(col.accessor(row.original) ?? "")));
  });
  const copy = () => copyOrReport(cells().map(tsvLine).join("\n"));

  function select(e: MouseEvent, extend: boolean) {
    const td = cellOf(e);
    if (!td) return;
    const end = { row: (td.parentElement as HTMLTableRowElement).sectionRowIndex, col: td.cellIndex };
    setRange({ start: (extend && range()?.start) || end, end });
  }

  function onMouseDown(e: MouseEvent & { currentTarget: HTMLElement }) {
    if (e.button !== LEFT_BUTTON || !cellOf(e)) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    select(e, e.shiftKey);
  }

  function onMouseOver(e: MouseEvent & { currentTarget: HTMLElement }) {
    if (range() && e.buttons === LEFT_BUTTON_HELD && document.activeElement === e.currentTarget) select(e, true);
  }

  function startWithKey(e: KeyboardEvent) {
    if (!STEPS[e.key] || !rows().length || !columns().length) return;
    e.preventDefault();
    setRange({ start: FIRST_CELL, end: FIRST_CELL });
  }

  function onKeyDown(e: KeyboardEvent & { currentTarget: HTMLTableElement }) {
    if (e.altKey) return;
    const current = range();
    if (!current) return startWithKey(e);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      return copy();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      clear();
      return;
    }
    const step = STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    const end = { row: current.end.row + step.row, col: current.end.col + step.col };
    const td = e.currentTarget.tBodies[0].rows[end.row]?.cells[end.col];
    if (!td) return;
    setRange({ start: e.shiftKey ? current.start : end, end });
    td.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  return {
    isActive: () => range() !== undefined,
    isMarked(row: number, col: number): boolean {
      const r = range();
      return r !== undefined && isBetween(row, r.start.row, r.end.row) && isBetween(col, r.start.col, r.end.col);
    },
    cells, columns: markedColumns, copy, clear, onMouseDown, onMouseOver, onKeyDown,
  };
}
