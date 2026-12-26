import { createEffect, createMemo, createSignal } from "solid-js";

export interface RowSelectionProps {
  /** The selection of a table in which the user can select several rows. */
  selectedKeys?: ReadonlySet<string>;
  /** Makes the selection of several rows possible. It takes the place of onSelect. */
  onSelectKeys?: (keys: ReadonlySet<string>, byClick?: boolean) => void;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** The selection of several rows. The row ids are in the displayed order, also those of rows that are not in the page. */
export function createRowSelection(props: RowSelectionProps, rowIds: () => string[]) {
  // The range starts at the anchor and ends at the last row, which the arrow keys move.
  let anchor: string | null = null;
  const [last, setLast] = createSignal<string | null>(null);
  const isOn = () => props.onSelectKeys !== undefined;
  const keys = () => props.selectedKeys ?? NO_KEYS;
  const ids = createMemo(() => (isOn() ? rowIds() : []));
  const indexes = createMemo(() => new Map(ids().map((id, index) => [id, index])));

  function select(next: Iterable<string>, lastRow: string | null, byClick = false) {
    setLast(lastRow);
    props.onSelectKeys?.(new Set(next), byClick);
  }

  function selectOne(id: string, byClick = false) {
    anchor = id;
    select([id], id, byClick);
  }

  function toggle(id: string) {
    anchor = id;
    const next = new Set(keys());
    if (!next.delete(id)) next.add(id);
    select(next, id);
  }

  function extendTo(id: string) {
    const start = anchor === null ? undefined : indexes().get(anchor);
    const end = indexes().get(id);
    if (start === undefined || end === undefined) return selectOne(id);
    select(ids().slice(Math.min(start, end), Math.max(start, end) + 1), id);
  }

  function click(e: MouseEvent, id: string) {
    if (e.shiftKey) return extendTo(id);
    if (e.metaKey) return toggle(id);
    selectOne(id, true);
  }

  function goBack() {
    const row = last();
    if (keys().size > 1 && row !== null && keys().has(row)) return selectOne(row);
    select([], null);
  }

  /** Handles Cmd+A and Escape. The result is false for other keys. */
  function handleKey(e: KeyboardEvent): boolean {
    if (!isOn()) return false;
    if (e.metaKey && e.key.toLowerCase() === "a") select(ids(), last());
    else if (e.key === "Escape" && keys().size > 0) goBack();
    else return false;
    e.preventDefault();
    return true;
  }

  // An action, for example a delete, must never use a row that the user does not see.
  createEffect(() => {
    if (!isOn()) return;
    const shown = indexes();
    const kept = [...keys()].filter((id) => shown.has(id));
    if (kept.length < keys().size) props.onSelectKeys?.(new Set(kept));
    if (kept.length === 1) {
      // A view can also select a row without a click. The table must show this row, and the keys must start from it.
      anchor = kept[0];
      setLast(kept[0]);
      return;
    }
    if (anchor !== null && (kept.length === 0 || !shown.has(anchor))) anchor = null;
    setLast((row) => (row !== null && kept.length > 0 && shown.has(row) ? row : null));
  });

  return {
    isOn, last, click, selectOne, extendTo, handleKey,
    has: (id: string) => keys().has(id),
    only: () => (keys().size === 1 ? [...keys()][0] : null),
    isSeveral: () => keys().size > 1,
  };
}
