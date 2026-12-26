import { Show } from "solid-js";
import type { Header } from "@tanstack/solid-table";
import { isRightAligned, type Col } from "./columns";

interface Props<T> {
  header: Header<T, unknown>;
  col: Col<T> | undefined;
  isLast: boolean;
  /** The place of a column that does not scroll. */
  offset?: string;
  title?: string;
  /** The number of columns that sort the rows. */
  sortCount: number;
}

/** The name of a column. A click sorts the rows, and a drag of the edge changes the width. */
export default function HeaderCell<T>(props: Props<T>) {
  const column = () => props.header.column;
  const toggleSort = (e: Event) => column().getToggleSortingHandler()?.(e);
  const direction = () => column().getIsSorted();

  function onKeyDown(e: KeyboardEvent) {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    toggleSort(e);
  }

  return (
    <th
      class={isRightAligned(props.col?.kind) ? "num" : ""}
      aria-sort={direction() ? (direction() === "asc" ? "ascending" : "descending") : undefined}
      classList={{ frozen: props.offset !== undefined }}
      style={{ width: props.isLast ? "auto" : `${props.header.getSize()}px`, left: props.offset }}
      title={props.title}
      tabIndex={0}
      onClick={toggleSort}
      onKeyDown={onKeyDown}
    >
      {column().columnDef.header as string}
      <Show when={direction()}>
        <span class="sort">{direction() === "asc" ? "↑" : "↓"}
          {props.sortCount > 1 && column().getSortIndex() + 1}</span>
      </Show>
      <span
        class="col-resize"
        title="Drag to change the width. Double-click to reset it."
        onMouseDown={(e) => { e.stopPropagation(); props.header.getResizeHandler()(e); }}
        onClick={(e) => e.stopPropagation()}
        onDblClick={() => column().resetSize()}
      />
    </th>
  );
}
