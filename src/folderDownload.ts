import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { counted, formatBytes } from "./format";
import { callSidecar } from "./sidecar";
import { endTask, reportError, reportInfo, reportSuccess, startTask, updateTask } from "./status";
import {
  createTransferRunner, reportTransferError, stateOfFiles, stoppedFrom, TransferStopped, type TransferCall, type TransferRunner,
} from "./transfer";
import { isFile, isRealFolder, type FileEntry } from "./views/fileSystems";
import type { ObjectPage } from "./views/objectStores";

const MAX_FAILURES_IN_A_ROW = 5;

interface RemoteItem { name: string; path: string }
interface FolderPage { folders: RemoteItem[]; files: RemoteItem[]; leftOut: number; nextToken: string | null }

interface RemoteStore {
  list: (folder: string, token: string | null) => Promise<FolderPage>;
  download: (path: string) => TransferCall;
}

interface FoundFile { path: string; relativePath: string[] }
interface Found { files: FoundFile[]; leftOut: number }

interface Outcome {
  saved: number;
  bytes: number;
  failed: number;
  firstFailure: string;
  stopped: boolean;
}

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

async function saveFiles(files: FoundFile[], save: (file: FoundFile, index: number) => Promise<{ bytes: number }>): Promise<Outcome> {
  const outcome: Outcome = { saved: 0, bytes: 0, failed: 0, firstFailure: "", stopped: false };
  let failuresInARow = 0;
  for (const [index, file] of files.entries()) {
    try {
      const { bytes } = await save(file, index);
      outcome.saved++;
      outcome.bytes += bytes;
      failuresInARow = 0;
    } catch (e) {
      if (stoppedFrom(e)) return { ...outcome, stopped: true };
      outcome.failed++;
      outcome.firstFailure ||= `${file.relativePath.join("/")}: ${String(e)}`;
      if (++failuresInARow === MAX_FAILURES_IN_A_ROW) return outcome;
    }
  }
  return outcome;
}

function leftOutNote(count: number): string {
  if (count === 0) return "";
  return ` The app did not save ${count === 1 ? "1 link or special item" : `${count} links or special items`}.`;
}

function failureText(name: string, count: number, note: string, { saved, failed, firstFailure, stopped }: Outcome): string {
  const notTried = count - saved - failed;
  const end = notTried > 0 && !stopped
    ? ` The app stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row and did not try ${counted(notTried, "file")}.`
    : "";
  return `Could not download ${failed} of ${counted(count, "file")} from "${name}".${end}${note} The first failure is ${firstFailure}`;
}

function reportOutcome(name: string, folder: string, { files, leftOut }: Found, outcome: Outcome): void {
  const note = leftOutNote(leftOut);
  const saved = `Saved ${counted(outcome.saved, "file")} (${formatBytes(outcome.bytes)}) to ${folder}${note && `.${note}`}`;
  const showsSaved = outcome.stopped || outcome.saved > 0;
  if (outcome.stopped) reportTransferError(`download of "${name}"`, new TransferStopped(saved));
  else if (showsSaved) reportSuccess(saved);
  if (outcome.failed > 0) reportError(failureText(name, files.length, showsSaved ? "" : note, outcome));
}

async function downloadTo(target: string, store: RemoteStore, { name, path }: RemoteItem, runner: TransferRunner, task: number) {
  const found = await findFiles(store, path, runner.checkStop,
    (count) => updateTask(task, { label: `Downloading "${name}"… ${counted(count, "file")} found` }));
  const { files } = found;
  if (files.length === 0) {
    reportInfo(`The folder "${name}" has no files, so the app saved nothing.${leftOutNote(found.leftOut)}`);
    return;
  }
  const folder = `${target}/${name}`;
  await callSidecar("transfer.createFolder", { folder });
  const label = `Downloading ${counted(files.length, "file")} from "${name}"…`;
  const outcome = await saveFiles(files, ({ path: file, relativePath }, index) => {
    const call = store.download(file);
    updateTask(task, stateOfFiles(label, index, files.length));
    return runner.run<{ bytes: number }>({ ...call, params: { ...call.params, folder, relativePath } },
      (progress) => updateTask(task, stateOfFiles(label, index, files.length, progress)));
  });
  reportOutcome(name, folder, found, outcome);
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
