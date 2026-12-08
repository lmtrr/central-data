import { createSignal, For, Show } from "solid-js";
import type { Table } from "@tanstack/solid-table";
import ChevronDown from "lucide-solid/icons/chevron-down";

const tables = new Map<string, Table<unknown>>();

export function registerTable(key: string, table: Table<unknown>): void {
  tables.set(key, table);
}

export function unregisterTable(key: string): void {
  tables.delete(key);
}

export function ColumnsChooser(props: { tableKey: string }) {
  const [open, setOpen] = createSignal(false);
  const table = () => tables.get(props.tableKey);
  return (
    <div class="columns-chooser">
      <button class="icon-btn" title="Columns" onClick={() => setOpen(!open())}>
        <ChevronDown size={14} />
      </button>
      <Show when={open() && table()}>
        {(t) => (
          <div class="popup">
            <For each={t().getAllLeafColumns()}>
              {(column) => (
                <div class="item" onClick={() => column.toggleVisibility()}>
                  <input type="checkbox" checked={column.getIsVisible()} readOnly />
                  {String(column.columnDef.header)}
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
    </div>
  );
}
