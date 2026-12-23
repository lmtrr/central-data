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

interface RemoteStore {
  list: (folder: string, token: string | null) => Promise<FolderPage>;
  download: (path: string) => TransferCall;
}

interface RemoteItems { folders: RemoteItem[]; files: RemoteItem[]; leftOut: number }
interface FolderPage extends RemoteItems { nextToken: string | null }
interface FoundFile { path: string; relativePath: string[] }
interface Found { files: FoundFile[]; leftOut: number }

interface Selection {
  /** The name of the folder in quotes, or the number of items. */
  subject: string;
  /** The start of the message when there is nothing to save. */
  noFiles: string;
  files: FoundFile[];
  /** The paths of the remote folders, and the names of each one in the place of the download. */
  folders: Map<string, string[]>;
  leftOut: number;
  /** The local folder that gets the files. */
  placeIn: (target: string) => string;
  /** The parameters that create the new local folders. The result is null when there are none. */
  newFolders: (place: string, files: FoundFile[]) => Record<string, unknown> | null;
}

function oneFolder({ name, path }: RemoteItem): Selection {
  return {
    subject: `"${name}"`,
    noFiles: `The folder "${name}" has no files`,
    files: [],
    folders: new Map([[path, []]]),
    leftOut: 0,
    placeIn: (target) => `${target}/${name}`,
    newFolders: (folder) => ({ folder }),
  };
}

function severalItems({ folders, files, leftOut }: RemoteItems): Selection {
  const subject = counted(folders.length + files.length + leftOut, "item");
  return {
    subject,
    noFiles: `The ${subject} have no files`,
    files: files.map(({ name, path }) => ({ path, relativePath: [name] })),
    folders: new Map(folders.map(({ name, path }) => [path, [name]])),
    leftOut,
    placeIn: (target) => target,
    newFolders: (place, found) => {
      const names = new Set(found.filter(({ relativePath }) => relativePath.length > 1).map(({ relativePath }) => relativePath[0]));
      return names.size === 0 ? null : { folders: [...names].map((name) => `${place}/${name}`) };
    },
  };
}

function sortEntries(entries: FileEntry[]): RemoteItems {
  const toItem = (entry: FileEntry): RemoteItem => ({ name: entry.pathSuffix, path: entry.path });
  const folders = entries.filter(isRealFolder).map(toItem);
  const files = entries.filter(isFile).map(toItem);
  return { folders, files, leftOut: entries.length - folders.length - files.length };
}

function fileSystem(service: WritableFileSystemType, conn: Connection): RemoteStore {
  const params = { baseUrl: conn.url, ...connExtras(conn) };
  const connectionId = conn.id;
  return {
    list: async (path) => {
      const entries = await callSidecar<FileEntry[]>(`${service}.list`, { ...params, path }, connectionId);
      return { ...sortEntries(entries), nextToken: null };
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
  store: RemoteStore, selection: Selection, checkStop: () => void, onFound: (count: number) => void,
): Promise<Found> {
  const files = [...selection.files];
  let { leftOut } = selection;
  // The loop also visits the folders that it adds. Azure can list one folder on two pages, but a map has it one time.
  const folders = new Map(selection.folders);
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

async function downloadTo(target: string, store: RemoteStore, selection: Selection, runner: TransferRunner, task: number) {
  const { subject } = selection;
  const { files, leftOut } = await findFiles(store, selection, runner.checkStop,
    (count) => updateTask(task, { label: `Downloading ${subject}… ${counted(count, "file")} found` }));
  const note = leftOutNote("save", leftOut);
  if (files.length === 0) {
    reportInfo(`${selection.noFiles}, so the app saved nothing.${note}`);
    return;
  }
  const folder = selection.placeIn(target);
  const newFolders = selection.newFolders(folder, files);
  if (newFolders) await callSidecar("transfer.createFolder", newFolders);
  const label = `Downloading ${counted(files.length, "file")} from ${subject}…`;
  const callOf = ({ path, relativePath }: FoundFile) => {
    const call = store.download(path);
    return { ...call, params: { ...call.params, folder, relativePath } };
  };
  const outcome = await transferFiles({ files, label, runner, task, callOf });
  const done = `Saved ${counted(outcome.complete, "file")} (${formatBytes(outcome.bytes)}) to ${folder}`;
  reportOutcome({ action: "download", subject, count: files.length, done, note }, outcome);
}

/** Asks for a local folder, and downloads the remote files and folders to it. Each folder becomes a new folder. */
async function download(store: RemoteStore, selection: Selection): Promise<void> {
  const runner = createTransferRunner();
  let task: number | undefined;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const target = await open({ directory: true });
    if (!target) return;
    task = startTask(`Downloading ${selection.subject}…`, undefined, runner.stop);
    await downloadTo(target, store, selection, runner, task);
  } catch (e) {
    reportTransferError(`download of ${selection.subject}`, e);
  } finally {
    if (task !== undefined) endTask(task);
  }
}

export const downloadFileSystemFolder = (service: WritableFileSystemType, conn: Connection, folder: RemoteItem) =>
  download(fileSystem(service, conn), oneFolder(folder));

export const downloadFileSystemItems = (service: WritableFileSystemType, conn: Connection, entries: FileEntry[]) =>
  download(fileSystem(service, conn), severalItems(sortEntries(entries)));

export const downloadObjectFolder = (service: ObjectStoreType, conn: Connection, folder: RemoteItem) =>
  download(objectStore(service, conn), oneFolder(folder));

export const downloadObjects = (service: ObjectStoreType, conn: Connection, items: Omit<RemoteItems, "leftOut">) =>
  download(objectStore(service, conn), severalItems({ ...items, leftOut: 0 }));
