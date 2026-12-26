import { For, Show } from "solid-js";
import type { Col } from "./columns";
import type { FrozenColumns } from "./frozenColumns";

interface Props<T> {
  columns: Col<T>[];
  isEmpty: boolean;
  frozen: FrozenColumns;
  onCopyJson?: () => void;
  onExportCsv: () => void;
}

/** The actions of a long result, next to its page controls. */
export default function ExportActions<T>(props: Props<T>) {
  return (
    <>
      <Show when={props.columns.length > 1}>
        <select aria-label="Freeze columns" value={props.frozen.count()} onChange={(e) => props.frozen.setCount(Number(e.currentTarget.value))}>
          <option value="0">Freeze columns</option>
          <For each={props.columns.slice(0, -1)}>{(col, index) =>
            <option value={index() + 1} selected={index() + 1 === props.frozen.count()} disabled={index() >= props.frozen.limit()}>Through {col.header}</option>
          }</For>
        </select>
      </Show>
      <Show when={props.onCopyJson}>
        {(copyJson) => <button disabled={props.isEmpty} onClick={() => copyJson()()}>Copy JSON</button>}
      </Show>
      <button disabled={props.isEmpty} onClick={() => props.onExportCsv()}>Export CSV</button>
    </>
  );
}
