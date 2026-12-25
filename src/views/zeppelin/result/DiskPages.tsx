import { createSignal, For, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { reportError } from "../../../status";
import { parseTsv } from "../../../zeppelin/helpers";
import { isNumeric, sampleRows } from "../../../zeppelin/resultSample";

/** Reads a large result from a temporary file, page by page, in the original order. */
export default function DiskPages(props: { data: string; close: () => void }) {
  const [page, setPage] = createSignal(0);
  const [pages, setPages] = createSignal(0);
  const [pending, setPending] = createSignal(true);
  const [rows, setRows] = createSignal<string[][]>([]);
  const split = props.data.indexOf("\n");
  const headers = props.data.slice(0, split).replace(/\r$/, "").split("\t");
  const sample = sampleRows(props.data);
  const cellClass = headers.map((_, i) => isNumeric(sample, i) ? "num" : undefined);
  let id: number | undefined;
  let closed = false;
  const release = () => { if (id !== undefined) void invoke("close_result", { id }).catch(reportError); };
  onCleanup(() => { closed = true; release(); });
  async function load(next: number) {
    setPending(true);
    try {
      if (id === undefined) {
        const snapshot = await invoke<[number, number]>("snapshot_result", { data: props.data.slice(split + 1) });
        id = snapshot[0];
        if (closed) return release();
        setPages(snapshot[1]);
      }
      const text = await invoke<string>("result_page", { id, page: next });
      if (closed) return;
      setRows(parseTsv("header\n" + text).rows);
      setPage(next);
    } catch (error) {
      if (!closed) { reportError(error); props.close(); }
    } finally { setPending(false); }
  }
  void load(0);
  return <div class="result-table">
    <div class="result-toolbar">
      <button onClick={props.close}>Return to grid</button>
      <button disabled={pending() || !page()} onClick={() => void load(page() - 1)}>Previous</button>
      <span>{pending() ? "Reading snapshot…" : `Page ${page() + 1} / ${pages()}`}</span>
      <button disabled={pending() || page() + 1 >= pages()} onClick={() => void load(page() + 1)}>Next</button>
    </div>
    <div class="table-wrap"><table class="data">
      <thead><tr><For each={headers}>{(h, i) => <th class={cellClass[i()]}>{h}</th>}</For></tr></thead>
      <tbody><For each={rows()}>{row => <tr><For each={row}>{(value, i) => <td class={cellClass[i()]}>{value}</td>}</For></tr>}</For></tbody>
    </table></div>
  </div>;
}
