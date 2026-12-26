import { createSignal } from "solid-js";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import PaneHeader from "../../components/PaneHeader";
import type { Query } from "./query";

interface Props<T> {
  tableKey: string;
  title: string;
  list: Query<T[]>;
  columns: Col<T>[];
  rowKey: (row: T) => string;
  emptyText: string;
  selectedKey: string | null;
  onSelect: (row: T) => void;
}

/** A list of an application with its own filter. */
export default function ListPane<T>(props: Props<T>) {
  const [filter, setFilter] = createSignal("");
  return (
    <div class="pane">
      <PaneHeader right={<ColumnsChooser tableKey={props.tableKey} />}>
        <span class="pane-title">{props.title}</span>
        <FilterInput class="pane-filter" placeholder="Filter" value={filter()} onChange={setFilter} />
      </PaneHeader>
      <DataTable
        tableKey={props.tableKey}
        data={props.list.data() ?? []}
        columns={props.columns}
        rowKey={props.rowKey}
        loading={props.list.loading()}
        error={props.list.error()}
        onRetry={props.list.reload}
        emptyText={props.emptyText}
        selectedKey={props.selectedKey}
        onSelect={props.onSelect}
        filter={filter()}
        hideChooser
      />
    </div>
  );
}
