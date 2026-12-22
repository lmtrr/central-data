import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { createInfiniteQuery } from "@tanstack/solid-query";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Copy from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Upload from "lucide-solid/icons/upload";
import DataTable, { type Col } from "../components/DataTable";
import RemotePreview from "../components/RemotePreview";
import SplitPane from "../components/SplitPane";
import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { copyText } from "../contextmenu";
import { pickAndUpload } from "../dragdrop";
import { dragOut } from "../dragout";
import { formatBytes } from "../format";
import { onRefreshRequest } from "../refresh";
import { folderTrail, registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { onFolderRequest } from "../store";
import { reportError, reportInfo, reportSuccess, runTask } from "../status";
import { confirmDialog, promptDialog } from "../dialogs";
import { queryClient } from "./spark/query";
import S3FolderSize from "./S3FolderSize";

const ROOT = "";
const STALE_MS = 10_000;
// The arrow keys change the selection fast. The preview waits until the selection stays the same.
const PREVIEW_DELAY_MS = 250;

interface S3Folder { name: string; path: string }
interface S3Object { name: string; key: string; size: number; lastModified: string | null; storageClass: string | null }
interface S3Page { folders: S3Folder[]; objects: S3Object[]; nextToken: string | null }

interface S3Entry {
  name: string;
  key: string;
  folder: boolean;
  size?: number;
  lastModified?: string | null;
  storageClass?: string | null;
}

const COLUMNS: Col<S3Entry>[] = [
  { id: "name", header: "Name", accessor: (e) => e.name, width: 360 },
  { id: "kind", header: "Kind", accessor: (e) => (e.folder ? "Folder" : "File"), width: 80 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => e.size, width: 100 },
  { id: "lastModified", header: "Modified", kind: "date", accessor: (e) => e.lastModified, width: 170 },
  { id: "storageClass", header: "Storage Class", accessor: (e) => e.storageClass, width: 130 },
];

// Accepts a prefix or an S3 URI of the bucket. A folder prefix ends with a slash.
export function normalizePrefix(raw: string, bucket: string): string {
  const text = raw.trim();
  const root = `s3://${bucket}`;
  const inBucket = text === root || text.startsWith(`${root}/`);
  const path = (inBucket ? text.slice(root.length) : text).replace(/^\/+/, "");
  return path === ROOT || path.endsWith("/") ? path : `${path}/`;
}

export function parentPrefix(prefix: string): string {
  return prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
}

const INVALID_NAME = 'A name cannot be empty, "." or "..", and cannot contain /';

function isValidName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !name.includes("/");
}

function toEntries(page: S3Page): S3Entry[] {
  return [
    ...page.folders.map((f) => ({ name: f.name, key: f.path, folder: true })),
    ...page.objects.map((o) => ({ ...o, folder: false })),
  ];
}

function ObjectPreview(props: { conn: () => Connection; entry: S3Entry }) {
  const [settled, setSettled] = createSignal(false);
  const timer = setTimeout(() => setSettled(true), PREVIEW_DELAY_MS);
  onCleanup(() => clearTimeout(timer));
  return (
    <Show when={props.entry.size} fallback={<div class="nothing">This object is empty.</div>}>
      <Show when={settled()}>
        <RemotePreview conn={props.conn} service="s3" name={props.entry.name} target={{ key: props.entry.key }} size={props.entry.size ?? 0} />
      </Show>
    </Show>
  );
}

export default function S3View(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const bucket = () => conn().s3?.bucket ?? "";
  const [prefix, setPrefix] = createSignal(ROOT);
  const [draft, setDraft] = createSignal(ROOT);
  const [filter, setFilter] = createSignal("");
  // S3 finds the names that start with this text. The filter finds a text in the loaded items only.
  const [startsWith, setStartsWith] = createSignal("");
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);

  // The prefix is a part of the query key, so a late answer for a different folder does not show.
  const listing = createInfiniteQuery(() => {
    const folder = prefix();
    const search = startsWith();
    return {
      queryKey: [conn().id, "s3.list", conn().s3, folder, search] as const,
      queryFn: ({ pageParam }: { pageParam: string | null }) => callSidecar<S3Page>(
        "s3.list",
        { ...connExtras(conn()), prefix: folder, ...(search ? { startsWith: search } : {}), ...(pageParam ? { continuationToken: pageParam } : {}) },
        conn().id,
      ),
      initialPageParam: null as string | null,
      getNextPageParam: (last: S3Page) => last.nextToken,
      staleTime: STALE_MS,
    };
  }, () => queryClient);
  const entries = createMemo(() => (listing.data?.pages ?? []).flatMap(toEntries));
  const selected = createMemo(() => entries().find((e) => e.key === selectedKey()) ?? null);
  const loading = () => listing.isLoading || listing.isFetchingNextPage;

  const s3Uri = (key: string) => `s3://${bucket()}/${key}`;
  const refresh = () => void listing.refetch();
  const loadMore = () => void listing.fetchNextPage();
  const retry = () => (listing.isFetchNextPageError ? loadMore() : refresh());
  const copy = (text: string) => void copyText(text).catch(reportError);

  function go(next: string) {
    setPrefix(next);
    setDraft(next);
    setSelectedKey(null);
    setFilter("");
    setStartsWith("");
  }

  onFolderRequest(conn().id, go);

  function submitPath() {
    if (draft() === prefix()) return refresh();
    go(normalizePrefix(draft(), bucket()));
  }

  async function download(entry: S3Entry) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({ defaultPath: entry.name });
      if (!dest) return;
      const result = await runTask(`Downloading "${entry.name}"…`, () => callSidecar<{ bytes: number }>(
        "s3.download", { ...connExtras(conn()), key: entry.key, dest }, conn().id));
      reportSuccess(`Saved ${formatBytes(result.bytes)} to ${dest}`);
    } catch (e) {
      reportError(e);
    }
  }

  async function change<T>(method: string, params: Record<string, unknown>, label: string, done: (result: T) => string) {
    try {
      const result = await runTask(label, () => callSidecar<T>(method, { ...connExtras(conn()), ...params }, conn().id));
      reportSuccess(done(result));
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn().id, "s3.list"] });
  }

  async function rename(entry: S3Entry) {
    const name = (await promptDialog({
      title: `Rename "${entry.name}"`,
      message: "S3 copies the object to the new name, and then the app deletes the old object.",
      confirmLabel: "Rename",
      initialValue: entry.name,
      placeholder: "Name",
    }))?.trim();
    if (name === undefined || name === entry.name) return;
    if (!isValidName(name)) { reportError(INVALID_NAME); return; }
    await change("s3.rename", { key: entry.key, destination: `${parentPrefix(entry.key)}${name}` },
      `Renaming "${entry.name}"…`, () => `Renamed "${entry.name}" to "${name}"`);
  }

  async function createFolder() {
    const parent = prefix();
    const name = (await promptDialog({ title: `New folder in ${s3Uri(parent)}`, confirmLabel: "Create", placeholder: "Name" }))?.trim();
    if (name === undefined) return;
    if (!isValidName(name)) { reportError(INVALID_NAME); return; }
    await change("s3.mkdir", { key: `${parent}${name}/` }, `Creating "${name}"…`, () => `Created "${name}"`);
  }

  async function remove(entry: S3Entry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.name}"?`,
      message: `${entry.folder ? `The app deletes all objects whose key starts with ${entry.key}` : `The app deletes ${entry.key}`} from the bucket ${bucket()}. You cannot undo this, unless the bucket keeps versions.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    const label = `Deleting "${entry.name}"…`;
    if (!entry.folder) { await change("s3.delete", { key: entry.key }, label, () => `Deleted "${entry.name}"`); return; }
    await change<{ deleted: number }>("s3.deleteFolder", { prefix: entry.key }, label,
      ({ deleted }) => `Deleted "${entry.name}" (${deleted} object${deleted === 1 ? "" : "s"})`);
  }

  async function copyLink(entry: S3Entry) {
    try {
      const { url } = await callSidecar<{ url: string }>("s3.link", { ...connExtras(conn()), key: entry.key }, conn().id);
      await copyText(url);
      reportInfo(`Copied a link to "${entry.name}". Each person with the link can read the file for one hour.`);
    } catch (e) {
      reportError(e);
    }
  }

  function dragEntry(entry: S3Entry, event: DragEvent) {
    event.preventDefault();
    if (entry.folder) return;
    dragOut({ name: entry.name, method: "s3.download", params: { ...connExtras(conn()), key: entry.key }, connectionId: conn().id });
  }

  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerBreadcrumb(props.tabKey,
    folderTrail(bucket(), prefix().split("/").slice(0, -1), (folders) => go(folders.map((name) => `${name}/`).join("")))));
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>);
  });
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  return (
    <div class="editor" data-drop-kind="s3" data-drop-conn={conn().id} data-drop-path={prefix()} data-drop-label={`Upload to ${s3Uri(prefix())}`}>
      <div class="toolbar">
        <button class="icon-btn" title="Up" disabled={prefix() === ROOT} onClick={() => go(parentPrefix(prefix()))}><ArrowUp /></button>
        <input
          class="hdfs-path"
          aria-label="Path"
          placeholder={s3Uri(ROOT)}
          value={draft()}
          spellcheck={false}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submitPath(); }}
        />
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
        <button title="Upload files to this folder" onClick={() => void pickAndUpload({ kind: "s3", connId: conn().id, path: prefix() })}>
          <Upload size={13} /> Upload
        </button>
        <button title="Create a folder in this folder" onClick={() => void createFolder()}><FolderPlus size={13} /> New folder</button>
      </div>
      <Show when={listing.hasNextPage}>
        <div class="console-note info">
          <span>This list is partial. {entries().length} items are loaded. The filter and the sort use only these items.</span>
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
        persistKey={`s3:${conn().id}`}
        defaultRatio={0.55}
        first={
          <div class="table-host">
            <DataTable
              tableKey={`s3-objects:${conn().id}`}
              data={entries()}
              columns={COLUMNS}
              rowKey={(e) => e.key}
              loading={loading()}
              error={listing.error ? String(listing.error) : null}
              onRetry={retry}
              emptyText={filter().trim() && entries().length ? "No loaded items match the filter" : "This folder is empty"}
              filter={filter()}
              selectedKey={selectedKey()}
              onSelect={(e) => setSelectedKey(e.key)}
              onRowDragStart={dragEntry}
              onOpen={(e) => { if (e.folder) go(e.key); }}
              rowMenu={(e) => [
                e.folder ? { label: "Open", onClick: () => go(e.key) } : { label: "Download…", onClick: () => void download(e) },
                { label: "Copy S3 URI", onClick: () => copy(s3Uri(e.key)) },
                { label: "Copy Key", onClick: () => copy(e.key) },
                ...(e.folder ? [] : [{ label: "Copy Temporary Link", onClick: () => void copyLink(e) }]),
                { label: "", separator: true },
                ...(e.folder ? [] : [{ label: "Rename…", onClick: () => void rename(e) }]),
                { label: "Delete…", onClick: () => void remove(e) },
              ]}
            />
          </div>
        }
        second={
          <Show when={selectedKey()} keyed fallback={<div class="nothing">Select a file to see its content. Double-click a folder to open it.</div>}>
            {(_key) => (
              <Show when={selected()}>
                {(entry) => (
                  <div class="pane">
                    <div class="detail-header">
                      <span class="app-name">{entry().name}</span>
                      <span class="app-id">{s3Uri(entry().key)}</span>
                      <span class="detail-actions">
                        <button onClick={() => copy(s3Uri(entry().key))}><Copy size={13} /> Copy S3 URI</button>
                        <button onClick={() => copy(entry().key)}><Copy size={13} /> Copy key</button>
                        <Show
                          when={!entry().folder}
                          fallback={<button onClick={() => go(entry().key)}><FolderOpen size={13} /> Open</button>}
                        >
                          <button onClick={() => void download(entry())}><Download size={13} /> Download</button>
                        </Show>
                      </span>
                    </div>
                    <Show when={!entry().folder} fallback={<S3FolderSize conn={conn} prefix={entry().key} />}>
                      <ObjectPreview conn={conn} entry={entry()} />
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
