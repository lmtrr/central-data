import { createSignal, For, onCleanup } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import PreviewTable, { type PreviewResult } from "../components/PreviewTable";
import SplitPane from "../components/SplitPane";
import { counted } from "../format";
import { callSidecar } from "../sidecar";
import { onRefreshRequest } from "../refresh";

const PREVIEW_ROW_LIMIT = 200;

export default function FileView(props: { tabKey: string; filePath: string }) {
  const format = () => props.filePath.split(".").pop()?.toUpperCase() ?? "";
  const [data, setData] = createSignal<PreviewResult | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  // The first row of each page up to the open one. A page with large rows is shorter than the limit.
  const [starts, setStarts] = createSignal([0]);
  const rowCount = () => data()?.rows?.length ?? 0;
  const [more, setMore] = createSignal(false);
  let request = 0;

  async function refresh(pages = starts()) {
    const n = ++request;
    setLoading(true);
    setError(null);
    try {
      const result = await callSidecar<PreviewResult & { hasMore?: boolean }>("file.preview", {
        path: props.filePath,
        offset: pages[pages.length - 1],
        limit: PREVIEW_ROW_LIMIT,
      });
      if (n !== request) return;
      setStarts(pages);
      setMore(result.hasMore === true);
      setData(result);
    } catch (e) {
      if (n === request) setError(String(e));
    } finally {
      if (n === request) setLoading(false);
    }
  }
  void refresh();
  onCleanup(onRefreshRequest(props.tabKey, () => void refresh()));

  return (
    <div class="editor">
      <div class="toolbar">
        <span class="badge">{format()}</span>
        <span>{counted(rowCount(), "row")}</span>
        <button disabled={loading() || starts().length === 1} onClick={() => void refresh(starts().slice(0, -1))}>Previous</button>
        <span>Page {starts().length}</span>
        <button disabled={loading() || !more()} onClick={() => void refresh([...starts(), starts()[starts().length - 1] + rowCount()])}>Next</button>
        <button class="icon-btn" title="Refresh" onClick={() => void refresh()}><RefreshCw /></button>
      </div>
      <SplitPane
        direction="horizontal"
        persistKey={`file:${props.tabKey}`}
        defaultRatio={0.25}
        first={
          <div class="kv-grid">
            <table>
              <For each={data()?.schema ?? []}>
                {(f) => <tr><td class="k">{f.name}</td><td>{f.type ?? ""}</td></tr>}
              </For>
            </table>
          </div>
        }
        second={
          <PreviewTable
            tableKey={`file-rows:${props.tabKey}`}
            preview={data()}
            loading={loading()}
            error={error()}
            onRetry={refresh}
          />
        }
      />
    </div>
  );
}
