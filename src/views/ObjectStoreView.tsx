import { isComposingKey } from "../composition";
import { errorText } from "../errorText";
import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { createInfiniteQuery } from "@tanstack/solid-query";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Copy from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import FilterInput from "../components/FilterInput";
import DataTable, { type Col } from "../components/DataTable";
import PinButton from "../components/PinButton";
import RefreshButton from "../components/RefreshButton";
import RemotePreview from "../components/RemotePreview";
import SelectedItems from "../components/SelectedItems";
import { createHeldPane } from "../components/heldPane";
import DetailHeader from "../components/DetailHeader";
import SplitPane from "../components/SplitPane";
import UploadButton from "../components/UploadButton";
import type { Connection, ObjectStoreType } from "../connections/types";
import { remoteName, renamedTo } from "../fileNames";
import { connExtras } from "../connections/params";
import { otherStorageError, pathInConnection } from "../connections/location";
import { callSidecar } from "../sidecar";
import { copyOrReport } from "../clipboard";
import { copyText } from "../contextmenu";
import { itemIcon } from "../fileIcons";
import { dragOut, type DraggableFile } from "../dragout";
import { deleteItems } from "../deleteItems";
import { downloadObjectFolder, downloadObjects } from "../folderDownload";
import { deleteFolder, downloadFile, type TransferCall } from "../transfer";
import { counted } from "../format";
import { pinMenuItem, replacePinnedFolder } from "../pinnedFolders";
import { onRefreshRequest } from "../refresh";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { onFolderRequest } from "../viewRequests";
import { reportError, reportInfo, reportSuccess, runTask } from "../status";
import { confirmDialog, promptDialog } from "../dialogs";
import { createServerSignal } from "./serverSignal";
import { invalidatePreviews, queryClient } from "./spark/query";
import ObjectFolderSize from "./ObjectFolderSize";
import { objectStore, objectUri, type ObjectPage } from "./objectStores";

const ROOT = "";
const STALE_MS = 10_000;
const FOLDER_DELETE_NOTE = " The delete of a folder deletes all objects whose key starts with its path.";

interface ObjectEntry {
  name: string;
  key: string;
  folder: boolean;
  size?: number;
  lastModified?: string | null;
  storageClass?: string | null;
}

const columns = (classLabel: string): Col<ObjectEntry>[] => [
  { id: "name", header: "Name", accessor: (e) => e.name, icon: (e) => itemIcon(e.name, e.folder), width: 360, flexible: true },
  { id: "kind", header: "Kind", accessor: (e) => (e.folder ? "Folder" : "File"), width: 80 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => e.size, width: 100 },
  { id: "lastModified", header: "Modified", kind: "date", accessor: (e) => e.lastModified, width: 170 },
  { id: "storageClass", header: classLabel, accessor: (e) => e.storageClass, width: 130 },
];

/** A folder prefix ends with a slash. */
export function normalizePrefix(raw: string): string {
  const path = raw.replace(/^\/+/, "");
  return path === ROOT || path.endsWith("/") ? path : `${path}/`;
}

export function parentPrefix(prefix: string): string {
  return prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
}

const INVALID_NAME = 'A name cannot be empty, "." or "..", and cannot contain /';

function nameProblem(name: string): string | null {
  return ["", ".", ".."].includes(name) || name.includes("/") ? INVALID_NAME : null;
}

function toEntries(page: ObjectPage): ObjectEntry[] {
  return [
    ...page.folders.map((f) => ({ name: f.name, key: f.path, folder: true })),
    ...page.objects.map((o) => ({ ...o, folder: false })),
  ];
}

// Azure lists a folder and its marker separately, and they can be on different pages.
const uniqueKeys = (entries: ObjectEntry[]) => [...new Map(entries.map((e) => [e.key, e])).values()];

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
  const listMethod = `${service}.list`;
  const root = () => store.root(conn());
  const [prefix, setPrefix] = createServerSignal<string>(conn, ROOT);
  const [draft, setDraft] = createServerSignal<string>(conn, ROOT);
  const [filter, setFilter] = createServerSignal(conn, "");
  // The server finds the names that start with this text. The filter finds a text in the loaded items only.
  const [startsWith, setStartsWith] = createServerSignal(conn, "");
  const [selectedKeys, setSelectedKeys] = createServerSignal<ReadonlySet<string>>(conn, new Set());

  const [enteredKey, setEnteredKey] = createServerSignal<string | null>(conn, null);
  const [keyToSelect, setKeyToSelect] = createServerSignal<string | null>(conn, null);

  // The prefix is a part of the query key, so a late answer for a different folder does not show.
  const listing = createInfiniteQuery(() => {
    const folder = prefix();
    const search = startsWith();
    return {
      queryKey: [conn().id, listMethod, store.source(conn()), folder, search] as const,
      queryFn: ({ pageParam }: { pageParam: string | null }) => callSidecar<ObjectPage>(
        listMethod,
        { ...connExtras(conn()), prefix: folder, ...(search ? { startsWith: search } : {}), ...(pageParam ? { continuationToken: pageParam } : {}) },
        conn().id,
      ),
      initialPageParam: null as string | null,
      getNextPageParam: (last: ObjectPage) => last.nextToken,
      staleTime: STALE_MS,
    };
  }, () => queryClient);
  const entries = createMemo(() => uniqueKeys((listing.data?.pages ?? []).flatMap(toEntries)));
  const chosen = createMemo(() => entries().filter((e) => selectedKeys().has(e.key)));
  const selected = () => (chosen().length === 1 ? chosen()[0] : null);
  // The pane of an item keeps its state when the list loads again.
  const selectedKey = createMemo(() => selected()?.key ?? null);
  const pane = createHeldPane(() => chosen().length > 0);
  const loading = () => listing.isLoading || listing.isFetchingNextPage;

  const uri = (key: string) => objectUri(conn(), key);
  function refresh() {
    void listing.refetch();
    invalidatePreviews(conn().id, service);
  }
  const loadMore = () => void listing.fetchNextPage();
  const retry = () => (listing.isFetchNextPageError ? loadMore() : refresh());

  function go(next: string) {
    setPrefix(next);
    setDraft(next);
    setSelectedKeys(new Set<string>());
    setFilter("");
    setStartsWith("");
    setEnteredKey(null);
    setKeyToSelect(null);
  }

  function enter(folder: string) {
    go(folder);
    if (folder !== ROOT) setEnteredKey(folder.slice(0, -1));
  }

  /** Opens the folder of the object if the address is the address of an object. */
  async function showObject(key: string) {
    const folder = parentPrefix(key);
    const name = key.slice(folder.length);
    const list = (search: object) => callSidecar<ObjectPage>(listMethod, { ...connExtras(conn()), prefix: folder, ...search }, conn().id);
    const hasObject = (page: ObjectPage) => page.objects.some((o) => o.key === key);
    try {
      const first = await list({});
      const isOnFirstPage = hasObject(first);
      const exists = isOnFirstPage || (first.nextToken !== null && hasObject(await list({ startsWith: name })));
      if (!exists || prefix() !== `${key}/` || draft() !== prefix()) return;
      go(folder);
      if (!isOnFirstPage) setStartsWith(name);
      setKeyToSelect(key);
    } catch (e) {
      // The view already shows the answer for the address.
      console.warn("the app cannot look for an object with this address", e);
    }
  }

  createEffect(() => {
    const key = enteredKey();
    if (key === null || listing.isLoading) return;
    setEnteredKey(null);
    if (!listing.hasNextPage && entries().length === 0) void showObject(key);
  });
  createEffect(() => {
    const key = keyToSelect();
    if (key === null || !entries().some((e) => e.key === key)) return;
    setKeyToSelect(null);
    setSelectedKeys(new Set([key]));
  });

  function selectKeys(keys: ReadonlySet<string>, byClick?: boolean) {
    const opensFolder = entries().some((e) => keys.has(e.key) && e.folder);
    pane.select(!!byClick && opensFolder, () => setSelectedKeys(keys));
  }

  onFolderRequest(conn().id, enter);

  function goToParent() {
    if (prefix() !== ROOT) go(parentPrefix(prefix()));
  }

  function submitPath() {
    if (draft() === prefix()) return refresh();
    const text = draft().trim();
    const path = pathInConnection(text, conn());
    if (path === null) return reportError(otherStorageError(text, conn()));
    enter(normalizePrefix(path));
  }

  function onPathKey(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Enter") submitPath();
    if (e.key === "Escape") setDraft(prefix());
  }

  const downloadOf = (entry: ObjectEntry): Omit<DraggableFile, "name"> =>
    ({ method: `${service}.download`, params: { ...connExtras(conn()), key: entry.key }, connectionId: conn().id });
  const download = (entry: ObjectEntry) => (entry.folder
    ? downloadObjectFolder(service, conn(), { name: entry.name, path: entry.key })
    : downloadFile(entry.name, downloadOf(entry)));

  function downloadSeveral(rows: ObjectEntry[]) {
    const items = (folder: boolean) => rows.filter((e) => e.folder === folder).map(({ name, key }) => ({ name, path: key }));
    return downloadObjects(service, conn(), { folders: items(true), files: items(false) });
  }

  const reload = () => void queryClient.invalidateQueries({ queryKey: [conn().id, listMethod] });

  async function change(method: string, params: Record<string, unknown>, label: string, done: string) {
    try {
      await runTask(label, () => callSidecar(method, { ...connExtras(conn()), ...params }, conn().id));
      reportSuccess(done);
    } catch (e) {
      reportError(e);
    }
    reload();
  }

  const deleteCall = ({ key, folder }: ObjectEntry): TransferCall => ({
    method: `${service}.${folder ? "deleteFolder" : "delete"}`,
    params: { ...connExtras(conn()), ...(folder ? { prefix: key } : { key }) },
    connectionId: conn().id,
  });

  const unpin = ({ key }: ObjectEntry) => replacePinnedFolder(conn().id, key, null);

  async function removeFolder(entry: ObjectEntry) {
    const { name } = entry;
    const isDeleted = await deleteFolder<{ deleted: number }>(name, "object", deleteCall(entry),
      ({ deleted }) => `Deleted "${name}" (${counted(deleted, "object")})`);
    if (isDeleted) unpin(entry);
    reload();
  }

  function newNameProblem(name: string, folder: boolean, renamedKey?: string): string | null {
    const isTaken = entries().some((e) => e.folder === folder && e.key !== renamedKey && remoteName(e.name) === name);
    return nameProblem(name) ?? (isTaken ? `"${name}" already exists.` : null);
  }

  async function rename(entry: ObjectEntry) {
    const answer = await promptDialog({
      title: `Rename "${entry.name}"`,
      message: `${store.name} copies the object to the new name, and then the app deletes the old object.`,
      confirmLabel: "Rename",
      initialValue: entry.name,
      placeholder: "Name",
      problem: (value) => (renamedTo(value, entry.name) === entry.name ? null : newNameProblem(remoteName(value), false, entry.key)),
    });
    const name = answer === null ? entry.name : renamedTo(answer, entry.name);
    if (name === entry.name) return;
    await change(`${service}.rename`, { key: entry.key, destination: `${parentPrefix(entry.key)}${name}` },
      `Renaming "${entry.name}"…`, `Renamed "${entry.name}" to "${name}"`);
  }

  async function createFolder() {
    const parent = prefix();
    const answer = await promptDialog({
      title: `New folder in ${uri(parent)}`, confirmLabel: "Create", placeholder: "Name",
      problem: (value) => newNameProblem(remoteName(value), true),
    });
    if (answer === null) return;
    const name = remoteName(answer);
    await change(`${service}.mkdir`, { key: `${parent}${name}/` }, `Creating "${name}"…`, `Created "${name}"`);
  }

  async function remove(entry: ObjectEntry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.name}"?`,
      message: `${entry.folder ? `The app deletes all objects whose key starts with ${entry.key}` : `The app deletes ${entry.key}`} ${store.deleteNote(root())}`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    if (entry.folder) { await removeFolder(entry); return; }
    await change(`${service}.delete`, { key: entry.key }, `Deleting "${entry.name}"…`, `Deleted "${entry.name}"`);
  }

  async function removeSeveral(rows: ObjectEntry[]) {
    const folderNote = rows.some((e) => e.folder) ? FOLDER_DELETE_NOTE : "";
    await deleteItems({
      // An object "data" and a folder "data/" can both exist, so the delete of the object keeps the pin of the folder.
      items: rows.map((e) => ({ name: e.name, call: deleteCall(e), onDeleted: e.folder ? () => unpin(e) : undefined })),
      note: `${store.deleteNote(root())}${folderNote}`,
      connectionId: conn().id,
      listMethod,
    });
  }

  async function copyLink(entry: ObjectEntry) {
    try {
      const { url } = await callSidecar<{ url: string }>(`${service}.link`, { ...connExtras(conn()), key: entry.key }, conn().id);
      await copyText(url);
      reportInfo(`Copied a link to "${entry.name}". Each person with the link can read the file for one hour.`);
    } catch (e) {
      reportError(e);
    }
  }

  function dragEntry(entry: ObjectEntry, event: DragEvent) {
    event.preventDefault();
    if (entry.folder) return;
    dragOut({ name: entry.name, ...downloadOf(entry) });
  }

  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerBreadcrumb(props.tabKey,
    folderTrail(root(), prefix().split("/").slice(0, -1), (folders) => go(folders.map((name) => `${name}/`).join("")))));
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
          value={draft()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={onPathKey}
        />
        <PinButton connId={conn().id} folder={prefix() === ROOT ? null : prefix()} />
        <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
        <UploadButton target={{ kind: service, connId: conn().id, path: prefix() }} />
        <button title="Create a folder in this folder" onClick={() => void createFolder()}><FolderPlus size={13} /> New folder</button>
      </div>
      <Show when={listing.hasNextPage}>
        <div class="console-note info">
          <span>This list is partial. The app loaded {counted(entries().length, "item")}. The filter and the sort use only the loaded items.</span>
          <Show when={filter().trim() && filter().trim() !== startsWith()}>
            <button onClick={() => setStartsWith(filter().trim())}>Find names that start with "{filter().trim()}"</button>
          </Show>
          <button disabled={listing.isFetching} onClick={loadMore}>Load more</button>
        </div>
      </Show>
      <Show when={startsWith()}>
        <div class="console-note info">
          <span>The list shows only the names that start with "{startsWith()}". Uppercase and lowercase are different.</span>
          <button onClick={() => { setStartsWith(""); setFilter(""); }}>Show all</button>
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
              loading={loading()}
              error={listing.error ? errorText(listing.error) : null}
              onRetry={retry}
              emptyText="This folder is empty"
              noMatchText="No loaded items match the filter"
              filter={filter()}
              selectedKeys={selectedKeys()}
              onSelectKeys={selectKeys}
              onRowDragStart={dragEntry}
              onOpen={(e) => { if (e.folder) go(e.key); }}
              onParent={goToParent}
              rowMenu={(e) => [
                ...(e.folder ? [{ label: "Open", onClick: () => go(e.key) }, pinMenuItem(conn().id, e.key)] : []),
                { label: "Download…", onClick: () => void download(e) },
                { label: store.uriLabel, onClick: () => copyOrReport(uri(e.key)) },
                { label: "Copy Key", onClick: () => copyOrReport(e.key) },
                ...(e.folder ? [] : [{ label: "Copy Temporary Link", onClick: () => void copyLink(e) }]),
                { label: "", separator: true },
                ...(e.folder ? [] : [{ label: "Rename…", onClick: () => void rename(e) }]),
                { label: "Delete…", danger: true, onClick: () => void remove(e) },
              ]}
              rowsMenu={(rows) => [
                { label: `Download ${rows.length} Items…`, onClick: () => void downloadSeveral(rows) },
                { label: `${store.uriLabel}s`, onClick: () => copyOrReport(rows.map((e) => uri(e.key)).join("\n")) },
                { label: "Copy Keys", onClick: () => copyOrReport(rows.map((e) => e.key).join("\n")) },
                { label: "", separator: true },
                { label: `Delete ${rows.length} Items…`, danger: true, onClick: () => void removeSeveral(rows) },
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
                          <button onClick={() => void download(entry())}><Download size={13} /> Download</button>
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
