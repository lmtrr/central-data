import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { Table } from "@tanstack/solid-table";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { createAnchoredStyle } from "./anchor";
import { closeOnEscape } from "./escape";
import { returnFocusOnClose } from "./focus";

const tables = new Map<string, Table<unknown>>();

export function registerTable(key: string, table: Table<unknown>): void {
  tables.set(key, table);
}

export function unregisterTable(key: string): void {
  tables.delete(key);
}

function ColumnsPopup(props: { table: Table<unknown>; anchor: HTMLElement; class?: string; onClose: () => void }) {
  let el!: HTMLDivElement;
  const style = createAnchoredStyle({ anchor: () => props.anchor, popup: () => el, edge: "right" });
  const onMouseDown = (e: MouseEvent) => {
    const target = e.target as Node;
    // The button closes the popup itself.
    if (!el.contains(target) && !props.anchor.contains(target)) props.onClose();
  };
  returnFocusOnClose();
  closeOnEscape(() => el, () => props.onClose());
  onMount(() => window.addEventListener("mousedown", onMouseDown));
  onCleanup(() => window.removeEventListener("mousedown", onMouseDown));
  return (
    <div ref={el} class={`popup ${props.class ?? ""}`} style={style()}>
      <For each={props.table.getAllLeafColumns()}>
        {(column) => (
          <label class="item">
            <input type="checkbox" checked={column.getIsVisible()} onChange={() => column.toggleVisibility()} />
            {String(column.columnDef.header)}
          </label>
        )}
      </For>
    </div>
  );
}

/** The button that opens the list of columns, for a table that is on the page. */
export function ColumnsButton(props: { table: () => Table<unknown> | undefined; popupClass?: string }) {
  const [open, setOpen] = createSignal(false);
  let button!: HTMLButtonElement;
  return (
    <>
      <button ref={button} class="icon-btn" title="Columns" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <ChevronDown size={14} />
      </button>
      <Show when={open() && props.table()}>
        {(table) => <ColumnsPopup table={table()} anchor={button} class={props.popupClass} onClose={() => setOpen(false)} />}
      </Show>
    </>
  );
}

export function ColumnsChooser(props: { tableKey: string }) {
  return (
    <div class="columns-chooser">
      <ColumnsButton table={() => tables.get(props.tableKey)} />
    </div>
  );
}
