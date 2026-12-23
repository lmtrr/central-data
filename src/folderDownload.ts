import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { leftOutNote, reportOutcome, transferFiles } from "./folderTransfer";
import { counted, formatBytes } from "./format";
import { callSidecar } from "./sidecar";
import { endTask, reportInfo, startTask, updateTask } from "./status";
import { createTransferRunner, reportTransferError, type TransferCall, type TransferRunner } from "./transfer";
import { isFile, isRealFolder, type FileEntry } from "./views/fileSystems";
import type { ObjectPage } from "./views/objectStores";

interface RemoteItem { name: string; path: string }
interface FolderPage { folders: RemoteItem[]; files: RemoteItem[]; leftOut: number; nextToken: string | null }

interface RemoteStore {
  list: (folder: string, token: string | null) => Promise<FolderPage>;
  download: (path: string) => TransferCall;
}

interface FoundFile { path: string; relativePath: string[] }
interface Found { files: FoundFile[]; leftOut: number }

function fileSystem(service: WritableFileSystemType, conn: Connection): RemoteStore {
  const params = { baseUrl: conn.url, ...connExtras(conn) };
  const connectionId = conn.id;
  const toItem = (entry: FileEntry): RemoteItem => ({ name: entry.pathSuffix, path: entry.path });
  return {
    list: async (path) => {
      const entries = await callSidecar<FileEntry[]>(`${service}.list`, { ...params, path }, connectionId);
      const folders = entries.filter(isRealFolder).map(toItem);
      const files = entries.filter(isFile).map(toItem);
      return { folders, files, leftOut: entries.length - folders.length - files.length, nextToken: null };
    },
    download: (path) => ({ method: `${service}.download`, params: { ...params, path }, connectionId }),
  };
}

function objectStore(service: ObjectStoreType, conn: Connection): RemoteStore {
  const params = connExtras(conn);
  const connectionId = conn.id;
  return {
    list: async (prefix, token) => {
      const { folders, objects, nextToken } = await callSidecar<ObjectPage>(
        `${service}.list`, { ...params, prefix, ...(token ? { continuationToken: token } : {}) }, connectionId);
      // A key with a slash at the end is the marker of a folder.
      const files = objects.filter(({ key }) => !key.endsWith("/")).map(({ name, key }) => ({ name, path: key }));
      return { folders, files, leftOut: 0, nextToken };
    },
    download: (key) => ({ method: `${service}.download`, params: { ...params, key }, connectionId }),
  };
}

async function findFiles(
  store: RemoteStore, root: string, checkStop: () => void, onFound: (count: number) => void,
): Promise<Found> {
  const files: FoundFile[] = [];
  let leftOut = 0;
  // The loop also visits the folders that it adds. Azure can list one folder on two pages, but a map has it one time.
  const folders = new Map<string, string[]>([[root, []]]);
  for (const [folder, parents] of folders) {
    let token: string | null = null;
    do {
      const page: FolderPage = await store.list(folder, token);
      checkStop();
      for (const { name, path } of page.files) files.push({ path, relativePath: [...parents, name] });
      for (const { name, path } of page.folders) folders.set(path, [...parents, name]);
      leftOut += page.leftOut;
      onFound(files.length);
      token = page.nextToken;
    } while (token);
  }
  return { files, leftOut };
}

async function downloadTo(target: string, store: RemoteStore, { name, path }: RemoteItem, runner: TransferRunner, task: number) {
  const { files, leftOut } = await findFiles(store, path, runner.checkStop,
    (count) => updateTask(task, { label: `Downloading "${name}"… ${counted(count, "file")} found` }));
  const note = leftOutNote("save", leftOut);
  if (files.length === 0) {
    reportInfo(`The folder "${name}" has no files, so the app saved nothing.${note}`);
    return;
  }
  const folder = `${target}/${name}`;
  await callSidecar("transfer.createFolder", { folder });
  const label = `Downloading ${counted(files.length, "file")} from "${name}"…`;
  const callOf = ({ path: file, relativePath }: FoundFile) => {
    const call = store.download(file);
    return { ...call, params: { ...call.params, folder, relativePath } };
  };
  const outcome = await transferFiles({ files, label, runner, task, callOf });
  const done = `Saved ${counted(outcome.complete, "file")} (${formatBytes(outcome.bytes)}) to ${folder}`;
  reportOutcome({ action: "download", name, count: files.length, done, note }, outcome);
}

/** Asks for a local folder, and downloads the remote folder with its subfolders to a new folder in it. */
async function downloadFolder(store: RemoteStore, folder: RemoteItem): Promise<void> {
  const runner = createTransferRunner();
  let task: number | undefined;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const target = await open({ directory: true });
    if (!target) return;
    task = startTask(`Downloading "${folder.name}"…`, undefined, runner.stop);
    await downloadTo(target, store, folder, runner, task);
  } catch (e) {
    reportTransferError(`download of "${folder.name}"`, e);
  } finally {
    if (task !== undefined) endTask(task);
  }
}

export const downloadFileSystemFolder = (service: WritableFileSystemType, conn: Connection, folder: RemoteItem) =>
  downloadFolder(fileSystem(service, conn), folder);

export const downloadObjectFolder = (service: ObjectStoreType, conn: Connection, folder: RemoteItem) =>
  downloadFolder(objectStore(service, conn), folder);
