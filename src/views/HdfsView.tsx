import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Download from "lucide-solid/icons/download";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Upload from "lucide-solid/icons/upload";
import { pickAndUpload } from "../dragdrop";
import { dragOut } from "../dragout";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import { hdfsBrowserUrl, openLink } from "../links";
import DataTable, { type Col } from "../components/DataTable";
import PreviewTable, { type PreviewResult } from "../components/PreviewTable";
import SplitPane from "../components/SplitPane";
import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { copyText } from "../contextmenu";
import { formatBytes, formatTime } from "../format";
import { onRefreshRequest } from "../refresh";
import { registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { reportError, reportInfo, reportSuccess, runTask, trackLoading } from "../status";
import { confirmDialog, promptDialog } from "../dialogs";
import { queryClient, sparkQuery } from "./spark/query";

const ROOT = "/";
const FOLDER = "DIRECTORY";
const LIST_STALE_MS = 10_000;
const TEXT_PREVIEW_BYTES = 65536;
const TABLE_PREVIEW_ROWS = 200;
const TABLE_FORMATS = new Set(["parquet", "orc", "avro", "csv"]);

interface HdfsEntry {
  pathSuffix: string;
  path: string;
  type: string;
  length: number;
  owner?: string;
  group?: string;
  permission?: string;
  replication?: number;
  blockSize?: number;
  modificationTime?: number;
}

interface HdfsChunk { bytes: number; binary: boolean; text: string }
interface HdfsSummary { directoryCount?: number; fileCount?: number; length?: number; spaceConsumed?: number }

const isFolder = (e: HdfsEntry) => e.type === FOLDER;

export function normalizePath(raw: string): string {
  const parts = raw.trim().split("/").filter(Boolean);
  return ROOT + parts.join("/");
}

export function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || ROOT;
}

const childPath = (folder: string, name: string) => `${folder === ROOT ? "" : folder}/${name}`;

function isValidName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/:]/.test(name);
}

const COLUMNS: Col<HdfsEntry>[] = [
  { id: "name", header: "Name", accessor: (e) => e.pathSuffix, width: 320 },
  { id: "kind", header: "Kind", accessor: (e) => (isFolder(e) ? "Folder" : "File"), width: 80 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.length), width: 100 },
  { id: "modified", header: "Modified", kind: "date", accessor: (e) => e.modificationTime, width: 170 },
  { id: "owner", header: "Owner", accessor: (e) => e.owner, width: 100 },
  { id: "group", header: "Group", accessor: (e) => e.group, width: 110 },
  { id: "permission", header: "Permission", accessor: (e) => e.permission, width: 100 },
  { id: "replication", header: "Replication", kind: "number", accessor: (e) => (isFolder(e) ? null : e.replication), width: 100 },
  { id: "blockSize", header: "Block Size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.blockSize), width: 110, defaultHidden: true },
];

function FolderInfo(props: { conn: () => Connection; entry: HdfsEntry }) {
  const summary = sparkQuery<HdfsSummary>(props.conn, "hdfs.summary", () => ({ path: props.entry.path }), LIST_STALE_MS);
  const rows = createMemo<[string, string][]>(() => {
    const s = summary.data();
    return [
      ["Owner", `${props.entry.owner ?? "—"}:${props.entry.group ?? "—"}`],
      ["Permission", props.entry.permission ?? "—"],
      ["Modified", formatTime(props.entry.modificationTime)],
      ["Files", s ? String(s.fileCount ?? 0) : "…"],
      ["Folders", s ? String(Math.max((s.directoryCount ?? 1) - 1, 0)) : "…"],
      ["Size", s ? formatBytes(s.length) : "…"],
      ["Space consumed", s ? formatBytes(s.spaceConsumed) : "…"],
    ];
  });
  return (
    <div class="kv-grid" style={{ flex: 1 }}>
      <Show when={summary.error()}>
        <div class="error-banner"><span class="msg">{summary.error()}</span><button onClick={summary.reload}>Retry</button></div>
      </Show>
      <table>
        <For each={rows()}>{([k, v]) => <tr><td class="k">{k}</td><td>{v}</td></tr>}</For>
      </table>
    </div>
  );
}

function TablePreview(props: { conn: () => Connection; entry: HdfsEntry }) {
  const preview = sparkQuery<PreviewResult>(
    props.conn, "hdfs.preview", () => ({ path: props.entry.path, limit: TABLE_PREVIEW_ROWS }), LIST_STALE_MS);
  return (
    <PreviewTable
      tableKey={`hdfs-preview:${props.conn().id}`}
      preview={preview.data()}
      loading={preview.loading()}
      error={preview.error()}
      onRetry={preview.reload}
    />
  );
}

function TextPreview(props: { conn: () => Connection; entry: HdfsEntry }) {
  const chunk = sparkQuery<HdfsChunk>(
    props.conn, "hdfs.read", () => ({ path: props.entry.path, length: TEXT_PREVIEW_BYTES }), LIST_STALE_MS);
  // The parts after the first one. New data for the first part makes them invalid.
  const [more, setMore] = createSignal<HdfsChunk[]>([]);
  const [loadingMore, setLoadingMore] = createSignal(false);
  createEffect(on(chunk.data, () => setMore([])));
  const shownBytes = () => [chunk.data(), ...more()].reduce((sum, c) => sum + (c?.bytes ?? 0), 0);
  const text = () => [chunk.data(), ...more()].map((c) => c?.text ?? "").join("");
  const partial = () => props.entry.length > shownBytes();
  trackLoading(chunk.loading);

  async function showMore() {
    const first = chunk.data();
    setLoadingMore(true);
    try {
      const next = await callSidecar<HdfsChunk>("hdfs.read", {
        baseUrl: props.conn().url, ...connExtras(props.conn()),
        path: props.entry.path, offset: shownBytes(), length: TEXT_PREVIEW_BYTES,
      }, props.conn().id);
      if (first !== chunk.data()) return;
      if (next.binary) reportInfo("The next part of the file is not text. Download the file to see it.");
      else setMore((parts) => [...parts, next]);
    } catch (e) {
      reportError(e);
    } finally {
      setLoadingMore(false);
    }
  }
  return (
    <>
      <Show when={chunk.error()}>
        <div class="error-banner"><span class="msg">{chunk.error()}</span><button onClick={chunk.reload}>Retry</button></div>
      </Show>
      <Show when={chunk.data()}>
        {(c) => (
          <Show when={!c().binary} fallback={<div class="nothing">This is a binary file. Download it to open it.</div>}>
            <Show when={partial()}>
              <div class="console-note">
                The first {formatBytes(shownBytes())} of {formatBytes(props.entry.length)} are shown.
                <button disabled={loadingMore()} onClick={() => void showMore()}>{loadingMore() ? "Loading…" : "Show more"}</button>
              </div>
            </Show>
            <div class="console-text nowrap"><pre class="hdfs-text">{text()}</pre></div>
          </Show>
        )}
      </Show>
    </>
  );
}

export default function HdfsView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [path, setPath] = createSignal(ROOT);
  const [draft, setDraft] = createSignal(ROOT);
  const [filter, setFilter] = createSignal("");
  const [selectedPath, setSelectedPath] = createSignal<string | null>(null);
  const entries = sparkQuery<HdfsEntry[]>(conn, "hdfs.list", () => ({ path: path() }), LIST_STALE_MS);
  const selected = createMemo(() => (entries.data() ?? []).find((e) => e.path === selectedPath()) ?? null);

  function go(next: string) {
    const clean = normalizePath(next);
    setPath(clean);
    setDraft(clean);
    setSelectedPath(null);
    setFilter("");
  }

  function openRow(target: EventTarget | null) {
    const id = (target as HTMLElement).closest("tr.row")?.getAttribute("data-row");
    const entry = (entries.data() ?? []).find((e) => e.path === id);
    if (entry && isFolder(entry)) go(entry.path);
  }

  async function download(entry: HdfsEntry) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({ defaultPath: entry.pathSuffix });
      if (!dest) return;
      const result = await runTask(`Downloading "${entry.pathSuffix}"…`, () => callSidecar<{ bytes: number }>(
        "hdfs.download", { baseUrl: conn().url, ...connExtras(conn()), path: entry.path, dest }, conn().id));
      reportSuccess(`Saved ${formatBytes(result.bytes)} to ${dest}`);
    } catch (e) {
      reportError(e);
    }
  }

  async function change(method: string, params: Record<string, unknown>, label: string, done: string) {
    try {
      await runTask(label, () => callSidecar(method, { baseUrl: conn().url, ...connExtras(conn()), ...params }, conn().id));
      reportSuccess(done);
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn().id, "hdfs.list"] });
  }

  async function askName(title: string, confirmLabel: string, initialValue = ""): Promise<string | null> {
    const name = (await promptDialog({ title, confirmLabel, initialValue, placeholder: "Name" }))?.trim();
    if (name === undefined || name === initialValue) return null;
    if (isValidName(name)) return name;
    reportError("A name cannot be empty and cannot contain / or :");
    return null;
  }

  async function createFolder() {
    const parent = path();
    const name = await askName(`New folder in ${parent}`, "Create");
    if (name) await change("hdfs.mkdir", { path: childPath(parent, name) }, `Creating "${name}"…`, `Created "${name}"`);
  }

  async function rename(entry: HdfsEntry) {
    const name = await askName(`Rename "${entry.pathSuffix}"`, "Rename", entry.pathSuffix);
    if (!name) return;
    const destination = childPath(parentPath(entry.path), name);
    await change("hdfs.rename", { path: entry.path, destination }, `Renaming "${entry.pathSuffix}"…`, `Renamed "${entry.pathSuffix}" to "${name}"`);
  }

  async function remove(entry: HdfsEntry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.pathSuffix}"?`,
      message: `${isFolder(entry) ? `The app deletes the folder ${entry.path} and all its content` : `The app deletes ${entry.path}`} from HDFS. It does not go to the HDFS trash. You cannot undo this.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    await change("hdfs.delete", { path: entry.path, recursive: isFolder(entry) }, `Deleting "${entry.pathSuffix}"…`, `Deleted "${entry.pathSuffix}"`);
  }

  // The webview drag is stopped. A native drag of a promised file takes its place.
  function dragEntry(entry: HdfsEntry, event: DragEvent) {
    event.preventDefault();
    if (isFolder(entry)) return;
    dragOut({
      name: entry.pathSuffix,
      method: "hdfs.download",
      params: { baseUrl: conn().url, ...connExtras(conn()), path: entry.path },
      connectionId: conn().id,
    });
  }

  const refresh = () => entries.reload();
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  createEffect(() => registerBreadcrumb(props.tabKey, path() === ROOT ? [ROOT] : path().split("/").filter(Boolean)));
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <>
        <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>
        <button
          class="icon-btn"
          title="Open in browser"
          onClick={() => void openLink(hdfsBrowserUrl(props.conn.url ?? "", path()))}
        >
          <ExternalLink />
        </button>
      </>,
    );
  });
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  const extension = (e: HdfsEntry) => e.pathSuffix.slice(e.pathSuffix.lastIndexOf(".") + 1).toLowerCase();

  return (
    <div class="editor" data-drop-kind="hdfs" data-drop-conn={conn().id} data-drop-path={path()} data-drop-label={`Upload to ${path()}`}>
      <div class="toolbar">
        <button class="icon-btn" title="Up" disabled={path() === ROOT} onClick={() => go(parentPath(path()))}><ArrowUp /></button>
        <input
          class="hdfs-path"
          value={draft()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") go(draft()); }}
        />
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
        <button title="Upload files to this folder" onClick={() => void pickAndUpload({ kind: "hdfs", connId: conn().id, path: path() })}>
          <Upload size={13} /> Upload
        </button>
        <button title="Create a folder in this folder" onClick={() => void createFolder()}><FolderPlus size={13} /> New folder</button>
      </div>
      <SplitPane
        direction="vertical"
        persistKey={`hdfs:${conn().id}`}
        defaultRatio={0.55}
        first={
          <div class="table-host" onDblClick={(e) => openRow(e.target)}>
            <DataTable
              tableKey={`hdfs-entries:${conn().id}`}
              data={entries.data() ?? []}
              columns={COLUMNS}
              rowKey={(e) => e.path}
              loading={entries.loading()}
              error={entries.error()}
              onRetry={refresh}
              emptyText="This folder is empty"
              filter={filter()}
              selectedKey={selectedPath()}
              onSelect={(e) => setSelectedPath(e.path)}
              onRowDragStart={dragEntry}
              rowMenu={(e) => [
                ...(isFolder(e) ? [{ label: "Open", onClick: () => go(e.path) }] : [{ label: "Download…", onClick: () => void download(e) }]),
                { label: "Copy Path", onClick: () => void copyText(e.path) },
                { label: "", separator: true },
                { label: "Rename…", onClick: () => void rename(e) },
                { label: "Delete…", onClick: () => void remove(e) },
              ]}
            />
          </div>
        }
        second={
          <Show when={selectedPath()} keyed fallback={<div class="nothing">Select a file to see its content. Double-click a folder to open it.</div>}>
            {(_path) => (
              <Show when={selected()}>
                {(entry) => (
                  <div class="pane">
                    <div class="detail-header">
                      <span class="app-name">{entry().pathSuffix}</span>
                      <span class="app-id">{entry().path}</span>
                      <span class="detail-actions">
                        <button onClick={() => void copyText(entry().path)}><Copy size={13} /> Copy path</button>
                        <Show when={!isFolder(entry())}>
                          <button onClick={() => void download(entry())}><Download size={13} /> Download</button>
                        </Show>
                      </span>
                    </div>
                    <Show when={isFolder(entry())}><FolderInfo conn={conn} entry={entry()} /></Show>
                    <Show when={!isFolder(entry()) && TABLE_FORMATS.has(extension(entry()))}>
                      <TablePreview conn={conn} entry={entry()} />
                    </Show>
                    <Show when={!isFolder(entry()) && !TABLE_FORMATS.has(extension(entry()))}>
                      <TextPreview conn={conn} entry={entry()} />
                    </Show>
                  </div>
                )}
              </Show>
            )}
          </Show>
        }
      />
    </div>
  );
}
