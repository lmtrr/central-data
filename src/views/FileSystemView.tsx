import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Download from "lucide-solid/icons/download";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Upload from "lucide-solid/icons/upload";
import { pickAndUpload } from "../dragdrop";
import { dragOut } from "../dragout";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import { openLink } from "../links";
import DataTable from "../components/DataTable";
import RemotePreview from "../components/RemotePreview";
import SplitPane from "../components/SplitPane";
import type { Connection, FileSystemType } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { copyText } from "../contextmenu";
import { formatBytes, formatTime } from "../format";
import { onRefreshRequest } from "../refresh";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { onFolderRequest } from "../store";
import { reportError, reportSuccess, runTask } from "../status";
import { confirmDialog, promptDialog } from "../dialogs";
import { FILE_SYSTEMS, isFile, isFolder, isOther, type FileEntry } from "./fileSystems";
import { queryClient, sparkQuery } from "./spark/query";

const ROOT = "/";
const LIST_STALE_MS = 10_000;

interface HdfsSummary { directoryCount?: number; fileCount?: number; length?: number; spaceConsumed?: number }

export function normalizePath(raw: string): string {
  const parts = raw.split("/").filter(Boolean);
  return ROOT + parts.join("/");
}

export function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || ROOT;
}

const childPath = (folder: string, name: string) => `${folder === ROOT ? "" : folder}/${name}`;

function FolderInfo(props: { conn: () => Connection; entry: FileEntry; hasSummary: boolean }) {
  const summary = sparkQuery<HdfsSummary>(
    props.conn, "hdfs.summary", () => ({ path: props.entry.path }), LIST_STALE_MS, () => props.hasSummary);
  const summaryRows = (): [string, string][] => {
    const s = summary.data();
    return [
      ["Files", s ? String(s.fileCount ?? 0) : "…"],
      ["Folders", s ? String(Math.max((s.directoryCount ?? 1) - 1, 0)) : "…"],
      ["Size", s ? formatBytes(s.length) : "…"],
      ["Space consumed", s ? formatBytes(s.spaceConsumed) : "…"],
    ];
  };
  const rows = createMemo<[string, string][]>(() => [
    ["Owner", `${props.entry.owner ?? "—"}:${props.entry.group ?? "—"}`],
    ["Permission", props.entry.permission ?? "—"],
    ["Modified", formatTime(props.entry.modificationTime)],
    ...(props.hasSummary ? summaryRows() : []),
  ]);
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

/** Shows the files of an HDFS cluster or of an SFTP server. */
export default function FileSystemView(props: { conn: Connection; service: FileSystemType; tabKey: string }) {
  const conn = () => props.conn;
  const fs = () => FILE_SYSTEMS[props.service];
  const method = (name: string) => `${props.service}.${name}`;
  // No path means that the server did not tell the home folder yet.
  const [path, setPath] = createSignal<string | null>(fs().startsInHome ? null : ROOT);
  const [draft, setDraft] = createSignal(path() ?? "");
  const [filter, setFilter] = createSignal("");
  const [selectedPath, setSelectedPath] = createSignal<string | null>(null);
  const home = sparkQuery<{ path: string }>(conn, method("home"), () => ({}), LIST_STALE_MS, () => path() === null);
  const entries = sparkQuery<FileEntry[]>(conn, method("list"), () => ({ path: path() }), LIST_STALE_MS, () => path() !== null);
  const shown = () => (path() === null ? home : entries);
  const selected = createMemo(() => (entries.data() ?? []).find((e) => e.path === selectedPath()) ?? null);

  function go(next: string) {
    const clean = normalizePath(next);
    setPath(clean);
    setDraft(clean);
    setSelectedPath(null);
    setFilter("");
  }

  onFolderRequest(conn().id, go);
  createEffect(() => {
    const folder = home.data()?.path;
    if (path() === null && folder !== undefined) go(folder);
  });

  async function download(entry: FileEntry) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({ defaultPath: entry.pathSuffix });
      if (!dest) return;
      const result = await runTask(`Downloading "${entry.pathSuffix}"…`, () => callSidecar<{ bytes: number }>(
        method("download"), { baseUrl: conn().url, ...connExtras(conn()), path: entry.path, dest }, conn().id));
      reportSuccess(`Saved ${formatBytes(result.bytes)} to ${dest}`);
    } catch (e) {
      reportError(e);
    }
  }

  async function change(action: string, params: Record<string, unknown>, label: string, done: string) {
    try {
      await runTask(label, () => callSidecar(method(action), { baseUrl: conn().url, ...connExtras(conn()), ...params }, conn().id));
      reportSuccess(done);
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn().id, method("list")] });
  }

  async function askName(title: string, confirmLabel: string, initialValue = ""): Promise<string | null> {
    const name = (await promptDialog({ title, confirmLabel, initialValue, placeholder: "Name" }))?.trim();
    if (name === undefined || name === initialValue) return null;
    if (fs().name.pattern.test(name) && name !== "." && name !== "..") return name;
    reportError(fs().name.error);
    return null;
  }

  async function upload() {
    const folder = path();
    if (folder !== null) await pickAndUpload({ kind: props.service, connId: conn().id, path: folder });
  }

  async function createFolder() {
    const parent = path();
    if (parent === null) return;
    const name = await askName(`New folder in ${parent}`, "Create");
    if (name) await change("mkdir", { path: childPath(parent, name) }, `Creating "${name}"…`, `Created "${name}"`);
  }

  async function rename(entry: FileEntry) {
    const name = await askName(`Rename "${entry.pathSuffix}"`, "Rename", entry.pathSuffix);
    if (!name) return;
    const destination = childPath(parentPath(entry.path), name);
    await change("rename", { path: entry.path, destination }, `Renaming "${entry.pathSuffix}"…`, `Renamed "${entry.pathSuffix}" to "${name}"`);
  }

  async function changePermission(entry: FileEntry) {
    const answer = await promptDialog({
      title: `Change the permission of "${entry.pathSuffix}"`,
      message: `Enter an octal number, for example 644 or 755.${isFolder(entry) ? " The content of the folder does not change." : ""}`,
      confirmLabel: "Change",
      initialValue: entry.permission,
      placeholder: "Permission",
    });
    const permission = answer?.trim();
    if (permission === undefined || permission === entry.permission) return;
    if (!fs().permission.pattern.test(permission)) { reportError(fs().permission.error); return; }
    await change("setPermission", { path: entry.path, permission },
      `Changing the permission of "${entry.pathSuffix}"…`, `The permission of "${entry.pathSuffix}" is now ${permission}`);
  }

  async function remove(entry: FileEntry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.pathSuffix}"?`,
      message: fs().deleteMessage(entry),
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    await change("delete", { path: entry.path, recursive: isFolder(entry) && !entry.link }, `Deleting "${entry.pathSuffix}"…`, `Deleted "${entry.pathSuffix}"`);
  }

  // The webview drag is stopped. A native drag of a promised file takes its place.
  function dragEntry(entry: FileEntry, event: DragEvent) {
    event.preventDefault();
    if (!isFile(entry)) return;
    dragOut({
      name: entry.pathSuffix,
      method: `${props.service}.download`,
      params: { baseUrl: conn().url, ...connExtras(conn()), path: entry.path },
      connectionId: conn().id,
    });
  }

  const refresh = () => shown().reload();
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  createEffect(() => {
    const folders = path()?.split("/").filter(Boolean);
    registerBreadcrumb(props.tabKey, folders ? folderTrail(ROOT, folders, (parts) => go(`/${parts.join("/")}`)) : []);
  });
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <>
        <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>
        <Show when={fs().browserUrl}>
          {(browserUrl) => (
            <button
              class="icon-btn"
              title="Open in browser"
              onClick={() => void openLink(browserUrl()(conn(), path() ?? ROOT))}
            >
              <ExternalLink />
            </button>
          )}
        </Show>
      </>,
    );
  });
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  return (
    <div
      class="editor"
      data-drop-kind={path() === null ? undefined : props.service}
      data-drop-conn={conn().id}
      data-drop-path={path() ?? undefined}
      data-drop-label={`Upload to ${path()}`}
    >
      <div class="toolbar">
        <button class="icon-btn" title="Up" disabled={path() === null || path() === ROOT} onClick={() => go(parentPath(path() ?? ROOT))}><ArrowUp /></button>
        <input
          class="hdfs-path"
          value={draft()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") go(draft().trim()); }}
        />
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
        <button title="Upload files to this folder" disabled={path() === null} onClick={() => void upload()}>
          <Upload size={13} /> Upload
        </button>
        <button title="Create a folder in this folder" disabled={path() === null} onClick={() => void createFolder()}><FolderPlus size={13} /> New folder</button>
      </div>
      <SplitPane
        direction="vertical"
        persistKey={`${props.service}:${conn().id}`}
        defaultRatio={0.55}
        first={
          <div class="table-host">
            <DataTable
              tableKey={`${props.service}-entries:${conn().id}`}
              data={entries.data() ?? []}
              columns={fs().columns}
              rowKey={(e) => e.path}
              loading={shown().loading()}
              error={shown().error()}
              onRetry={refresh}
              emptyText="This folder is empty"
              filter={filter()}
              selectedKey={selectedPath()}
              onSelect={(e) => setSelectedPath(e.path)}
              onRowDragStart={dragEntry}
              onOpen={(e) => { if (isFolder(e)) go(e.path); }}
              rowMenu={(e) => [
                ...(isFolder(e) ? [{ label: "Open", onClick: () => go(e.path) }] : []),
                ...(isFile(e) ? [{ label: "Download…", onClick: () => void download(e) }] : []),
                { label: "Copy Path", onClick: () => void copyText(e.path) },
                { label: "", separator: true },
                { label: "Rename…", onClick: () => void rename(e) },
                // The server would change the target of a link, and the list shows the permission of the link itself.
                ...(e.link ? [] : [{ label: "Change Permission…", onClick: () => void changePermission(e) }]),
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
                        <Show when={isFile(entry())}>
                          <button onClick={() => void download(entry())}><Download size={13} /> Download</button>
                        </Show>
                      </span>
                    </div>
                    <Show when={isFolder(entry())}><FolderInfo conn={conn} entry={entry()} hasSummary={fs().hasFolderSummary} /></Show>
                    <Show when={isOther(entry())}>
                      <div class="nothing">This item is not a file or a folder, so the app cannot show or download it.</div>
                    </Show>
                    <Show when={isFile(entry())}>
                      <RemotePreview conn={conn} service={props.service} name={entry().pathSuffix} target={{ path: entry().path }} size={entry().length} />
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
