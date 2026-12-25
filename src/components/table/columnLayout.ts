import { createMemo, createSignal } from "solid-js";
import type { ColumnSizingState, Updater, VisibilityState } from "@tanstack/solid-table";
import { setSetting, setting } from "../../store";
import { columnWidth, flexibleWidth, type Col } from "./columns";

interface Options<T> {
  tableKey: () => string;
  columns: () => Col<T>[];
  /** The width of the visible part of the table. It is Infinity before the first measurement. */
  viewport: () => number;
  /** The width that is not for the columns. */
  reserved: () => number;
}

const updated = <V,>(updater: Updater<V>, old: V): V =>
  (typeof updater === "function" ? (updater as (old: V) => V)(old) : updater);

/** The visible columns and their widths. The app keeps the changes of the user. */
export function createColumnLayout<T>({ tableKey, columns, viewport, reserved }: Options<T>) {
  const visibilityKey = () => `columns:${tableKey()}`;
  const widthsKey = () => `widths:${tableKey()}`;
  const hiddenByDefault = Object.fromEntries(columns().filter((c) => c.defaultHidden).map((c) => [c.id, false]));
  const [visibility, setVisibility] = createSignal<VisibilityState>(
    { ...hiddenByDefault, ...setting<VisibilityState>(visibilityKey(), {}) });
  const [widths, setWidths] = createSignal(setting<ColumnSizingState>(widthsKey(), {}));

  const visible = createMemo(() => columns().filter((c) => visibility()[c.id] !== false));
  const flexible = createMemo(() => visible().find((c) => c.flexible && widths()[c.id] === undefined));
  const flexedWidth = createMemo(() => {
    const col = flexible();
    if (!col || viewport() === Infinity) return undefined;
    // With the widths that the user set, a drag of a different column would also change this one, and the edge would not
    // follow the mouse.
    const others = visible().filter((c) => c !== col).reduce((sum, c) => sum + columnWidth(c), 0);
    return flexibleWidth(columnWidth(col), viewport() - others - reserved());
  });
  const sizing = createMemo<ColumnSizingState>(() => {
    const col = flexible();
    const width = flexedWidth();
    return col && width !== undefined ? { [col.id]: width, ...widths() } : widths();
  });

  function resize(updater: Updater<ColumnSizingState>) {
    const next = updated(updater, widths());
    const col = flexible();
    // A click on the edge without a movement also comes here. The user did not set a width.
    if (col && next[col.id] === flexedWidth()) return;
    setWidths(next);
    setSetting(widthsKey(), next);
  }

  function changeVisibility(updater: Updater<VisibilityState>) {
    const next = updated(updater, visibility());
    setVisibility(next);
    setSetting(visibilityKey(), { ...next });
  }

  return { visibility, visible, sizing, resize, changeVisibility };
}
