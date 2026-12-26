import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Copy from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { copyOrReport } from "../clipboard";
import DataTable, { type Col } from "../components/DataTable";
import DetailHeader from "../components/DetailHeader";
import FilterInput from "../components/FilterInput";
import { createHeldPane } from "../components/heldPane";
import PinButton from "../components/PinButton";
import RefreshButton from "../components/RefreshButton";
import RemotePreview from "../components/RemotePreview";
import SelectedItems from "../components/SelectedItems";
import SplitPane from "../components/SplitPane";
import UploadButton from "../components/UploadButton";
import { isComposingKey } from "../composition";
import type { Connection, ObjectStoreType } from "../connections/types";
import { itemIcon } from "../fileIcons";
import { counted } from "../format";
import { pinMenuItem } from "../pinnedFolders";
import { onRefreshRequest } from "../refresh";
import { onFolderRequest } from "../viewRequests";
import { objectChanges } from "./objectChanges";
import { createObjectFolder, ROOT, type ObjectEntry } from "./objectFolder";
import ObjectFolderSize from "./ObjectFolderSize";
import { objectStore, objectUri } from "./objectStores";

const columns = (classLabel: string): Col<ObjectEntry>[] => [
  { id: "name", header: "Name", accessor: (e) => e.name, icon: (e) => itemIcon(e.name, e.folder), width: 360, flexible: true },
  { id: "kind", header: "Kind", accessor: (e) => (e.folder ? "Folder" : "File"), width: 80 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => e.size, width: 100 },
  { id: "lastModified", header: "Modified", kind: "date", accessor: (e) => e.lastModified, width: 170 },
  { id: "storageClass", header: classLabel, accessor: (e) => e.storageClass, width: 130 },
];

function ObjectPreview(props: { conn: () => Connection; entry: ObjectEntry }) {
  return (
    <Show when={props.entry.size} fallback={<div class="nothing">This object is empty.</div>}>
      <RemotePreview conn={props.conn} service={props.conn().type as ObjectStoreType} name={props.entry.name} target={{ key: props.entry.key }} size={props.entry.size ?? 0} />
    </Show>
  );
}

export default function ObjectStoreView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  // The type of a connection never changes.
  const service = props.conn.type as ObjectStoreType;
  const store = objectStore(service);
  const cols = columns(store.classLabel);
  const uri = (key: string) => objectUri(conn(), key);
  const folder = createObjectFolder(conn, service);
  const { prefix, entries, filter, startsWith, selectedKeys, setSelectedKeys, go, goToParent, refresh } = folder;
  const changes = objectChanges(service, conn, prefix, entries);

  const chosen = createMemo(() => entries().filter((e) => selectedKeys().has(e.key)));
  const selected = () => (chosen().length === 1 ? chosen()[0] : null);
  // The pane of an item keeps its state when the list loads again.
  const selectedKey = createMemo(() => selected()?.key ?? null);
  const pane = createHeldPane(() => chosen().length > 0);

  function selectKeys(keys: ReadonlySet<string>, byClick?: boolean) {
    const opensFolder = entries().some((e) => keys.has(e.key) && e.folder);
    pane.select(!!byClick && opensFolder, () => setSelectedKeys(keys));
  }

  function onPathKey(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Enter") folder.submitPath();
    if (e.key === "Escape") folder.setDraft(prefix());
  }

  onFolderRequest(conn().id, folder.enter);
  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerBreadcrumb(props.tabKey,
    folderTrail(store.root(conn()), prefix().split("/").slice(0, -1), (names) => go(names.map((name) => `${name}/`).join("")))));
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <RefreshButton connId={conn().id} onClick={refresh} />);
  });
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  return (
    <div class="editor" data-drop-kind={service} data-drop-conn={conn().id} data-drop-path={prefix()} data-drop-label={`Upload to ${uri(prefix())}`}>
      <div class="toolbar">
        <button class="icon-btn" title="Parent folder (⌘↑)" disabled={prefix() === ROOT} onClick={goToParent}><ArrowUp /></button>
        <input
          class="hdfs-path"
          aria-label="Path"
          placeholder={uri(ROOT)}
          value={folder.draft()}
          spellcheck={false}
          onInput={(e) => folder.setDraft(e.currentTarget.value)}
          onKeyDown={onPathKey}
        />
        <PinButton connId={conn().id} folder={prefix() === ROOT ? null : prefix()} />
        <FilterInput placeholder="Filter" value={filter()} onChange={folder.setFilter} />
        <UploadButton target={{ kind: service, connId: conn().id, path: prefix() }} />
        <button title="Create a folder in this folder" onClick={() => void changes.createFolder()}><FolderPlus size={13} /> New folder</button>
      </div>
      <Show when={folder.isPartial()}>
        <div class="console-note info">
          <span>This list is partial. The app loaded {counted(entries().length, "item")}. The filter and the sort use only the loaded items.</span>
          <Show when={filter().trim() && filter().trim() !== startsWith()}>
            <button onClick={() => folder.setStartsWith(filter().trim())}>Find names that start with "{filter().trim()}"</button>
          </Show>
          <button disabled={folder.isFetching()} onClick={folder.loadMore}>Load more</button>
        </div>
      </Show>
      <Show when={startsWith()}>
        <div class="console-note info">
          <span>The list shows only the names that start with "{startsWith()}". Uppercase and lowercase are different.</span>
          <button onClick={() => { folder.setStartsWith(""); folder.setFilter(""); }}>Show all</button>
        </div>
      </Show>
      <SplitPane
        direction="vertical"
        persistKey={`${service}:${conn().id}`}
        defaultRatio={0.55}
        open={pane.isOpen()}
        onClose={() => setSelectedKeys(new Set<string>())}
        first={
          <div class="table-host">
            <DataTable
              tableKey={`${service}-objects:${conn().id}`}
              data={entries()}
              columns={cols}
              rowKey={(e) => e.key}
              loading={folder.loading()}
              error={folder.error()}
              onRetry={folder.retry}
              emptyText="This folder is empty"
              noMatchText="No loaded items match the filter"
              filter={filter()}
              selectedKeys={selectedKeys()}
              onSelectKeys={selectKeys}
              onRowDragStart={changes.dragEntry}
              onOpen={(e) => { if (e.folder) go(e.key); }}
              onParent={goToParent}
              rowMenu={(e) => [
                ...(e.folder ? [{ label: "Open", onClick: () => go(e.key) }, pinMenuItem(conn().id, e.key)] : []),
                { label: "Download…", onClick: () => void changes.download(e) },
                { label: store.uriLabel, onClick: () => copyOrReport(uri(e.key)) },
                { label: "Copy Key", onClick: () => copyOrReport(e.key) },
                ...(e.folder ? [] : [{ label: "Copy Temporary Link", onClick: () => void changes.copyLink(e) }]),
                { label: "", separator: true },
                ...(e.folder ? [] : [{ label: "Rename…", onClick: () => void changes.rename(e) }]),
                { label: "Delete…", danger: true, onClick: () => void changes.remove(e) },
              ]}
              rowsMenu={(rows) => [
                { label: `Download ${rows.length} Items…`, onClick: () => void changes.downloadSeveral(rows) },
                { label: `${store.uriLabel}s`, onClick: () => copyOrReport(rows.map((e) => uri(e.key)).join("\n")) },
                { label: "Copy Keys", onClick: () => copyOrReport(rows.map((e) => e.key).join("\n")) },
                { label: "", separator: true },
                { label: `Delete ${rows.length} Items…`, danger: true, onClick: () => void changes.removeSeveral(rows) },
              ]}
            />
          </div>
        }
        second={
          <Show when={chosen().length > 1} fallback={
            <Show when={selectedKey()} keyed>
              {(_key) => (
                <Show when={selected()}>
                  {(entry) => (
                    <div class="pane">
                      <DetailHeader name={entry().name} id={uri(entry().key)}>
                        <button onClick={() => copyOrReport(uri(entry().key))}><Copy size={13} /> {store.uriLabel}</button>
                        <button onClick={() => copyOrReport(entry().key)}><Copy size={13} /> Copy key</button>
                        <Show
                          when={!entry().folder}
                          fallback={<button onClick={() => go(entry().key)}><FolderOpen size={13} /> Open</button>}
                        >
                          <button onClick={() => void changes.download(entry())}><Download size={13} /> Download</button>
                        </Show>
                      </DetailHeader>
                      <Show when={!entry().folder} fallback={<ObjectFolderSize conn={conn} prefix={entry().key} />}>
                        <ObjectPreview conn={conn} entry={entry()} />
                      </Show>
                    </div>
                  )}
                </Show>
              )}
            </Show>
          }>
            <SelectedItems count={chosen().length} fileSizes={chosen().filter((e) => !e.folder).map((e) => e.size ?? 0)} />
          </Show>
        }
      />
    </div>
  );
}
