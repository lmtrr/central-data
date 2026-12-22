import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { Table } from "@tanstack/solid-table";
import ChevronDown from "lucide-solid/icons/chevron-down";

const tables = new Map<string, Table<unknown>>();

export function registerTable(key: string, table: Table<unknown>): void {
  tables.set(key, table);
}

export function unregisterTable(key: string): void {
  tables.delete(key);
}

function ColumnsPopup(props: { table: Table<unknown>; class?: string; onClose: () => void }) {
  let el: HTMLDivElement | undefined;
  const onMouseDown = (e: MouseEvent) => {
    // The parent also has the button, and the button closes the popup itself.
    if (!el?.parentElement?.contains(e.target as Node)) props.onClose();
  };
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") props.onClose(); };
  onMount(() => {
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
  });
  onCleanup(() => {
    window.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("keydown", onKeyDown);
  });
  return (
    <div ref={el} class={`popup ${props.class ?? ""}`}>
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
  return (
    <>
      <button class="icon-btn" title="Columns" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <ChevronDown size={14} />
      </button>
      <Show when={open() && props.table()}>
        {(table) => <ColumnsPopup table={table()} class={props.popupClass} onClose={() => setOpen(false)} />}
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
