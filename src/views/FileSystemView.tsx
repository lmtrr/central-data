import { createEffect, createMemo, onCleanup, Show, untrack } from "solid-js";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import Download from "lucide-solid/icons/download";
import FolderPlus from "lucide-solid/icons/folder-plus";
import FolderSearch from "lucide-solid/icons/folder-search";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import { compareNames } from "../sortOrder";
import { isComposingKey } from "../composition";
import { openLink } from "../links";
import FilterInput from "../components/FilterInput";
import DataTable from "../components/DataTable";
import DetailGrid, { type Detail } from "../components/DetailGrid";
import PinButton from "../components/PinButton";
import RefreshButton from "../components/RefreshButton";
import RemotePreview from "../components/RemotePreview";
import SelectedItems from "../components/SelectedItems";
import { createHeldPane } from "../components/heldPane";
import DetailHeader from "../components/DetailHeader";
import SplitPane from "../components/SplitPane";
import UploadButton from "../components/UploadButton";
import type { Connection, FileSystemType } from "../connections/types";
import { connExtras } from "../connections/params";
import { otherStorageError, pathInConnection } from "../connections/location";
import { copyOrReport } from "../clipboard";
import { formatBytes, formatTime } from "../format";
import { pinMenuItem } from "../pinnedFolders";
import { onRefreshRequest } from "../refresh";
import { callSidecar } from "../sidecar";
import { reportError } from "../status";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { setSetting, setting } from "../store";
import { onFolderRequest } from "../viewRequests";
import { fileSystemChanges, parentPath } from "./fileSystemChanges";
import { FILE_SYSTEMS, isFile, isFolder, isOther, isWritable, permissionLabel, type FileEntry } from "./fileSystems";
import { createServerSignal, serverAddress } from "./serverSignal";
import { cachedQuery, invalidatePreviews, queryClient, sparkQuery } from "./spark/query";

const ROOT = "/";
const LIST_STALE_MS = 10_000;
const HOME = "~";
const REVEAL_LABEL = "Show in Finder";

interface HdfsSummary { directoryCount?: number; fileCount?: number; length?: number; spaceConsumed?: number }

function normalizePath(raw: string): string {
  const parts = raw.split("/").filter(Boolean);
  return ROOT + parts.join("/");
}

function FolderInfo(props: { conn: () => Connection; entry: FileEntry; hasSummary: boolean }) {
  const summary = sparkQuery<HdfsSummary>(
    props.conn, "hdfs.summary", () => ({ path: props.entry.path }), LIST_STALE_MS, () => props.hasSummary);
  const summaryRows = (): Detail[] => {
    const s = summary.data();
    return [
      ["Files", s ? String(s.fileCount ?? 0) : "…"],
      ["Folders", s ? String(Math.max((s.directoryCount ?? 1) - 1, 0)) : "…"],
      ["Size", s ? formatBytes(s.length) : "…"],
      ["Space consumed", s ? formatBytes(s.spaceConsumed) : "…"],
    ];
  };
  const rows = createMemo<Detail[]>(() => [
    ["Owner", `${props.entry.owner ?? "—"}:${props.entry.group ?? "—"}`],
    ["Permission", permissionLabel(props.entry) ?? "—"],
    ["Modified", formatTime(props.entry.modificationTime)],
    ...(props.hasSummary ? summaryRows() : []),
  ]);
  return (
    <>
      <Show when={summary.error()}>
        <div class="error-banner"><span class="msg">{summary.error()}</span><button onClick={summary.reload}>Retry</button></div>
      </Show>
      <DetailGrid rows={rows()} />
    </>
  );
}

const foldersFirst = (a: FileEntry, b: FileEntry) =>
  Number(isFolder(b)) - Number(isFolder(a)) || compareNames(a.pathSuffix, b.pathSuffix);

const SHOW_HIDDEN_FILES = "showHiddenFiles";

/** Shows the files of an HDFS cluster, of an SFTP server or of this Mac. */
export default function FileSystemView(props: { conn: Connection; service: FileSystemType; tabKey: string }) {
  const conn = () => props.conn;
  const fs = () => FILE_SYSTEMS[props.service];
  const method = (name: string) => `${props.service}.${name}`;
  // A second try can stop the sidecar again if the first one stopped it, and a local read has no network failure.
  if (props.service === "local") queryClient.setQueryDefaults([props.conn.id], { retry: false });
  // No path means that the server did not tell the home folder yet.
  const [path, setPath] = createServerSignal<string | null>(conn, fs().startsInHome ? null : ROOT);
  const [draft, setDraft] = createServerSignal(conn, path() ?? "");
  const [filter, setFilter] = createServerSignal(conn, "");
  const [selectedPaths, setSelectedPaths] = createServerSignal<ReadonlySet<string>>(conn, new Set());
  const [enteredPath, setEnteredPath] = createServerSignal<string | null>(conn, null);
  const [fileToSelect, setFileToSelect] = createServerSignal<string | null>(conn, null);
  // The settings of the connection are in the parameters, so a change of them does not use the old answer.
  const home = cachedQuery(() => [conn().id, method("home"), connExtras(conn())], readHome, LIST_STALE_MS, () => path() === null);
  const entries = sparkQuery<FileEntry[]>(conn, method("list"), () => ({ path: path() }), LIST_STALE_MS, () => path() !== null);
  const shown = () => (path() === null ? home : entries);
  const showsHidden = () => setting(SHOW_HIDDEN_FILES, false);
  // A home folder has many hidden files. In a file system for data, a dot file is a normal find.
  const hidesDotFiles = () => fs().startsInHome && !showsHidden() && !filter().trim().startsWith(".");
  const isHidden = (name: string) => name.startsWith(".") && hidesDotFiles();
  const listed = createMemo(() => (entries.data() ?? []).filter((e) => !isHidden(e.pathSuffix)).sort(foldersFirst));
  const chosen = createMemo(() => (entries.data() ?? []).filter((e) => selectedPaths().has(e.path)));
  const selected = () => (chosen().length === 1 ? chosen()[0] : null);
  const pane = createHeldPane(() => chosen().length > 0);
  // The pane of an item keeps its state when the list loads again.
  const selectedPath = createMemo(() => selected()?.path ?? null);

  function selectPaths(paths: ReadonlySet<string>, byClick?: boolean) {
    const opensFolder = (entries.data() ?? []).some((e) => paths.has(e.path) && isFolder(e));
    pane.select(!!byClick && opensFolder, () => setSelectedPaths(paths));
  }

  async function readHome() {
    const server = serverAddress(conn());
    const folder = await callSidecar<{ path: string }>(method("home"), connExtras(conn()), conn().id);
    return { path: folder.path, server };
  }

  function go(next: string) {
    const clean = normalizePath(next);
    setPath(clean);
    setDraft(clean);
    setSelectedPaths(new Set<string>());
    setFilter("");
    setEnteredPath(null);
    setFileToSelect(null);
  }

  function enter(address: string) {
    const entered = pathInConnection(address, conn());
    if (entered === null) return reportError(otherStorageError(address, conn()));
    go(entered);
    setEnteredPath(path());
  }

  /** Opens the folder of the file if the address is the address of a file. */
  async function showFile(address: string) {
    const folder = parentPath(address);
    try {
      const siblings = await callSidecar<FileEntry[]>(method("list"), { baseUrl: conn().url, ...connExtras(conn()), path: folder }, conn().id);
      // macOS can store a name in its decomposed form, and typed text has the composed form.
      const file = siblings.find((e) => e.path.normalize() === address.normalize() && !isFolder(e));
      if (!file || path() !== address || draft() !== address) return;
      go(folder);
      if (isHidden(file.pathSuffix)) setFilter(file.pathSuffix);
      setFileToSelect(file.path);
    } catch (e) {
      // The view already shows the answer for the address.
      console.warn("the app cannot look for a file with this address", e);
    }
  }

  createEffect(() => {
    const address = enteredPath();
    if (address === null || address === ROOT || entries.loading()) return;
    // HDFS lists a file as its own content. The other servers refuse the list of a file.
    const canBeFile = entries.error() !== null || entries.data()?.some((e) => e.path === address);
    setEnteredPath(null);
    if (canBeFile) void showFile(address);
  });
  createEffect(() => {
    const file = fileToSelect();
    if (file === null || !listed().some((e) => e.path === file)) return;
    setFileToSelect(null);
    setSelectedPaths(new Set([file]));
  });

  const hasParent = () => path() !== null && path() !== ROOT;
  function goToParent() {
    if (hasParent()) go(parentPath(path()!));
  }

  async function submitPath() {
    const text = draft().trim();
    if (!fs().startsInHome || (text !== HOME && !text.startsWith(`${HOME}/`))) return enter(text);
    try {
      const folder = await callSidecar<{ path: string }>(method("home"), { ...connExtras(conn()), folder: HOME }, conn().id);
      // The user can change the text during the request.
      if (draft().trim() === text) enter(folder.path + text.slice(HOME.length));
    } catch (e) {
      reportError(e);
    }
  }

  function onPathKey(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Enter") void submitPath();
    if (e.key === "Escape") setDraft(path() ?? "");
  }

  onFolderRequest(conn().id, enter);
  createEffect(() => {
    const folder = home.data();
    // After an edit of the address, the query shows the answer of the old server for a moment.
    if (path() === null && folder?.server === serverAddress(conn())) go(folder.path);
  });

  const service = untrack(() => props.service);
  const changes = isWritable(service) ? fileSystemChanges(service, conn, path, hidesDotFiles, () => entries.data() ?? []) : undefined;

  function refresh() {
    shown().reload();
    invalidatePreviews(conn().id, service);
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  createEffect(() => {
    const folders = path()?.split("/").filter(Boolean);
    registerBreadcrumb(props.tabKey, folders ? folderTrail(ROOT, folders, (parts) => go(`/${parts.join("/")}`)) : []);
  });
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <>
        <RefreshButton connId={conn().id} onClick={refresh} />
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
      data-drop-kind={changes && path() !== null ? props.service : undefined}
      data-drop-conn={conn().id}
      data-drop-path={path() ?? undefined}
      data-drop-hides-dot-files={hidesDotFiles() ? "true" : undefined}
      data-drop-label={`Upload to ${path()}`}
    >
      <div class="toolbar">
        <button class="icon-btn" title="Parent folder (⌘↑)" disabled={!hasParent()} onClick={goToParent}><ArrowUp /></button>
        <input
          class="hdfs-path"
          aria-label="Path"
          value={draft()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={onPathKey}
        />
        <PinButton connId={conn().id} folder={path() === ROOT ? null : path()} />
        <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
        <Show when={fs().startsInHome}>
          <button class="icon-btn" classList={{ active: showsHidden() }} title="Show hidden files" aria-label="Show hidden files"
            aria-pressed={showsHidden()} onClick={() => setSetting(SHOW_HIDDEN_FILES, !showsHidden())}>
            <Show when={showsHidden()} fallback={<EyeOff />}><Eye /></Show>
          </button>
        </Show>
        <Show when={changes}>
          {(can) => (
            <>
              <UploadButton target={can().uploadTarget()} />
              <button title="Create a folder in this folder" disabled={path() === null} onClick={() => void can().createFolder()}><FolderPlus size={13} /> New folder</button>
            </>
          )}
        </Show>
      </div>
      <SplitPane
        direction="vertical"
        persistKey={`${props.service}:${conn().id}`}
        defaultRatio={0.55}
        open={pane.isOpen()}
        onClose={() => setSelectedPaths(new Set<string>())}
        first={
          <div class="table-host">
            <DataTable
              tableKey={`${props.service}-entries:${conn().id}`}
              data={listed()}
              columns={fs().columns}
              rowKey={(e) => e.path}
              loading={shown().loading()}
              error={shown().error()}
              onRetry={refresh}
              emptyText={entries.data()?.length ? "This folder has only hidden files" : "This folder is empty"}
              filter={filter()}
              selectedKeys={selectedPaths()}
              onSelectKeys={selectPaths}
              onRowDragStart={changes?.dragEntry}
              onOpen={(e) => { if (isFolder(e)) go(e.path); }}
              onParent={goToParent}
              rowMenu={(e) => [
                ...(isFolder(e) ? [{ label: "Open", onClick: () => go(e.path) }, pinMenuItem(conn().id, e.path)] : []),
                ...(changes?.downloadItems(e) ?? []),
                { label: "Copy Path", onClick: () => copyOrReport(e.path) },
                ...(fs().reveal ? [{ label: REVEAL_LABEL, onClick: () => void fs().reveal?.(e.path) }] : []),
                ...(changes?.changeItems(e) ?? []),
              ]}
              rowsMenu={(rows) => [
                ...(changes ? [{ label: `Download ${rows.length} Items…`, onClick: () => void changes.downloadSeveral(rows) }] : []),
                { label: "Copy Paths", onClick: () => copyOrReport(rows.map((e) => e.path).join("\n")) },
                ...(changes ? [
                  { label: "", separator: true },
                  { label: `Delete ${rows.length} Items…`, danger: true, onClick: () => void changes.removeSeveral(rows) },
                ] : []),
              ]}
            />
          </div>
        }
        second={
          <Show when={chosen().length > 1} fallback={
            <Show when={selectedPath()} keyed>
              {(_path) => (
                <Show when={selected()}>
                  {(entry) => (
                    <div class="pane">
                      <DetailHeader name={entry().pathSuffix} id={entry().path}>
                        <button onClick={() => copyOrReport(entry().path)}><Copy size={13} /> Copy path</button>
                        <Show when={fs().reveal}>
                          {(reveal) => <button onClick={() => void reveal()(entry().path)}><FolderSearch size={13} /> {REVEAL_LABEL}</button>}
                        </Show>
                        <Show when={isFile(entry()) && changes}>
                          {(can) => <button onClick={() => void can().download(entry())}><Download size={13} /> Download</button>}
                        </Show>
                      </DetailHeader>
                      <Show when={isFolder(entry())}><FolderInfo conn={conn} entry={entry()} hasSummary={fs().hasFolderSummary} /></Show>
                      <Show when={isOther(entry())}>
                        <div class="nothing">This item is not a file or a folder, so the app cannot read it.</div>
                      </Show>
                      <Show when={isFile(entry())}>
                        <RemotePreview conn={conn} service={props.service} name={entry().pathSuffix} target={{ path: entry().path }} size={entry().length} />
                      </Show>
                    </div>
                  )}
                </Show>
              )}
            </Show>
          }>
            <SelectedItems count={chosen().length} fileSizes={chosen().filter(isFile).map((e) => e.length)} />
          </Show>
        }
      />
    </div>
  );
}
