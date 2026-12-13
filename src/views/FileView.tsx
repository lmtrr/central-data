import { createSignal, For, onCleanup } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import PreviewTable, { type PreviewResult } from "../components/PreviewTable";
import SplitPane from "../components/SplitPane";
import { callSidecar } from "../sidecar";
import { onRefreshRequest } from "../refresh";

const PREVIEW_ROW_LIMIT = 200;

export default function FileView(props: { tabKey: string; filePath: string }) {
  const format = () => props.filePath.split(".").pop()?.toUpperCase() ?? "";
  const [data, setData] = createSignal<PreviewResult | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [offset, setOffset] = createSignal(0);
  const [more, setMore] = createSignal(false);
  let request = 0;

  async function refresh(start = offset()) {
    const n = ++request;
    setLoading(true);
    setError(null);
    try {
      const result = await callSidecar<PreviewResult>("file.preview", {
        path: props.filePath,
        offset: start,
        limit: PREVIEW_ROW_LIMIT + 1,
      });
      if (n !== request) return;
      setOffset(start);
      setMore((result.rows?.length ?? 0) > PREVIEW_ROW_LIMIT);
      setData({ ...result, rows: result.rows?.slice(0, PREVIEW_ROW_LIMIT) });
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
        <span>{data()?.rows?.length ?? 0} rows</span>
        <button disabled={loading() || !offset()} onClick={() => void refresh(offset() - PREVIEW_ROW_LIMIT)}>Previous</button>
        <span>Page {offset() / PREVIEW_ROW_LIMIT + 1}</span>
        <button disabled={loading() || !more()} onClick={() => void refresh(offset() + PREVIEW_ROW_LIMIT)}>Next</button>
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
