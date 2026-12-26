import { createEffect, createMemo, onCleanup, Show, untrack } from "solid-js";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import Download from "lucide-solid/icons/download";
import FolderPlus from "lucide-solid/icons/folder-plus";
import FolderSearch from "lucide-solid/icons/folder-search";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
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
import { copyOrReport } from "../clipboard";
import { formatBytes, formatTime } from "../format";
import { pinMenuItem } from "../pinnedFolders";
import { onRefreshRequest } from "../refresh";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { setSetting } from "../store";
import { onFolderRequest } from "../viewRequests";
import { fileSystemChanges } from "./fileSystemChanges";
import { createFileSystemFolder, LIST_STALE_MS, ROOT, SHOW_HIDDEN_FILES } from "./fileSystemFolder";
import { FILE_SYSTEMS, isFile, isFolder, isOther, isWritable, permissionLabel, type FileEntry } from "./fileSystems";
import { queryClient, sparkQuery } from "./spark/query";

const REVEAL_LABEL = "Show in Finder";

interface HdfsSummary { directoryCount?: number; fileCount?: number; length?: number; spaceConsumed?: number }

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

/** Shows the files of an HDFS cluster, of an SFTP server or of this Mac. */
export default function FileSystemView(props: { conn: Connection; service: FileSystemType; tabKey: string }) {
  const conn = () => props.conn;
  const service = untrack(() => props.service);
  const fs = FILE_SYSTEMS[service];
  // A second try can stop the sidecar again if the first one stopped it, and a local read has no network failure.
  if (service === "local") queryClient.setQueryDefaults([props.conn.id], { retry: false });
  const folder = createFileSystemFolder(conn, service);
  const { path, entries, listed, selectedPaths, setSelectedPaths, go, goToParent, refresh } = folder;
  const changes = isWritable(service) ? fileSystemChanges(service, conn, path, folder.hidesDotFiles, entries) : undefined;

  const chosen = createMemo(() => entries().filter((e) => selectedPaths().has(e.path)));
  const selected = () => (chosen().length === 1 ? chosen()[0] : null);
  // The pane of an item keeps its state when the list loads again.
  const selectedPath = createMemo(() => selected()?.path ?? null);
  const pane = createHeldPane(() => chosen().length > 0);

  function selectPaths(paths: ReadonlySet<string>, byClick?: boolean) {
    const opensFolder = entries().some((e) => paths.has(e.path) && isFolder(e));
    pane.select(!!byClick && opensFolder, () => setSelectedPaths(paths));
  }

  function onPathKey(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Enter") void folder.submitPath();
    if (e.key === "Escape") folder.setDraft(path() ?? "");
  }

  onFolderRequest(conn().id, folder.enter);
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  createEffect(() => {
    const folders = path()?.split("/").filter(Boolean);
    registerBreadcrumb(props.tabKey, folders ? folderTrail(ROOT, folders, (parts) => go(`/${parts.join("/")}`)) : []);
  });
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <>
        <RefreshButton connId={conn().id} onClick={refresh} />
        <Show when={fs.browserUrl}>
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
      data-drop-kind={changes && path() !== null ? service : undefined}
      data-drop-conn={conn().id}
      data-drop-path={path() ?? undefined}
      data-drop-hides-dot-files={folder.hidesDotFiles() ? "true" : undefined}
      data-drop-label={`Upload to ${path()}`}
    >
      <div class="toolbar">
        <button class="icon-btn" title="Parent folder (⌘↑)" disabled={!folder.hasParent()} onClick={goToParent}><ArrowUp /></button>
        <input
          class="hdfs-path"
          aria-label="Path"
          value={folder.draft()}
          spellcheck={false}
          onInput={(e) => folder.setDraft(e.currentTarget.value)}
          onKeyDown={onPathKey}
        />
        <PinButton connId={conn().id} folder={path() === ROOT ? null : path()} />
        <FilterInput placeholder="Filter" value={folder.filter()} onChange={folder.setFilter} />
        <Show when={fs.startsInHome}>
          <button class="icon-btn" classList={{ active: folder.showsHidden() }} title="Show hidden files" aria-label="Show hidden files"
            aria-pressed={folder.showsHidden()} onClick={() => setSetting(SHOW_HIDDEN_FILES, !folder.showsHidden())}>
            <Show when={folder.showsHidden()} fallback={<EyeOff />}><Eye /></Show>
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
        persistKey={`${service}:${conn().id}`}
        defaultRatio={0.55}
        open={pane.isOpen()}
        onClose={() => setSelectedPaths(new Set<string>())}
        first={
          <div class="table-host">
            <DataTable
              tableKey={`${service}-entries:${conn().id}`}
              data={listed()}
              columns={fs.columns}
              rowKey={(e) => e.path}
              loading={folder.loading()}
              error={folder.error()}
              onRetry={refresh}
              emptyText={entries().length ? "This folder has only hidden files" : "This folder is empty"}
              filter={folder.filter()}
              selectedKeys={selectedPaths()}
              onSelectKeys={selectPaths}
              onRowDragStart={changes?.dragEntry}
              onOpen={(e) => { if (isFolder(e)) go(e.path); }}
              onParent={goToParent}
              rowMenu={(e) => [
                ...(isFolder(e) ? [{ label: "Open", onClick: () => go(e.path) }, pinMenuItem(conn().id, e.path)] : []),
                ...(changes?.downloadItems(e) ?? []),
                { label: "Copy Path", onClick: () => copyOrReport(e.path) },
                ...(fs.reveal ? [{ label: REVEAL_LABEL, onClick: () => void fs.reveal?.(e.path) }] : []),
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
                        <Show when={fs.reveal}>
                          {(reveal) => <button onClick={() => void reveal()(entry().path)}><FolderSearch size={13} /> {REVEAL_LABEL}</button>}
                        </Show>
                        <Show when={isFile(entry()) && changes}>
                          {(can) => <button onClick={() => void can().download(entry())}><Download size={13} /> Download</button>}
                        </Show>
                      </DetailHeader>
                      <Show when={isFolder(entry())}><FolderInfo conn={conn} entry={entry()} hasSummary={fs.hasFolderSummary} /></Show>
                      <Show when={isOther(entry())}>
                        <div class="nothing">This item is not a file or a folder, so the app cannot read it.</div>
                      </Show>
                      <Show when={isFile(entry())}>
                        <RemotePreview conn={conn} service={service} name={entry().pathSuffix} target={{ path: entry().path }} size={entry().length} />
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
