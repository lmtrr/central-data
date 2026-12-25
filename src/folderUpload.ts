import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { confirmDialog } from "./dialogs";
import { remoteName } from "./fileNames";
import { leftOutNote, reportOutcome, transferFiles } from "./folderTransfer";
import { counted, formatBytes } from "./format";
import { callSidecar } from "./sidecar";
import { endTask, reportError, reportInfo, startTask } from "./status";
import { createTransferRunner, reportTransferError, stoppedFrom, type TransferCall } from "./transfer";
import { isObjectStore, objectUri, type ObjectPage } from "./views/objectStores";
import { queryClient } from "./views/spark/query";

interface LocalFile { path: string; relativePath: string[]; size: number }
export interface LocalFolder { folder: true; folders: string[][]; files: LocalFile[]; skipped: number }

interface NewFolder {
  /** The address that the user sees. */
  place: string;
  keepsEmptyFolders: boolean;
  /** The result is false when the app finds that the folder exists. The sidecar can also fail for this reason. */
  create: (subfolders: string[][], checkStop: () => void) => Promise<boolean>;
  upload: (file: LocalFile) => TransferCall;
}

function inFileSystem(service: WritableFileSystemType, conn: Connection, parent: string, name: string): NewFolder {
  const root = `${parent === "/" ? "" : parent}/${name}`;
  const params = { baseUrl: conn.url, ...connExtras(conn) };
  const pathOf = (names: string[]) => [root, ...names.map(remoteName)].join("/");
  return {
    place: root,
    keepsEmptyFolders: true,
    create: async (subfolders, checkStop) => {
      for (const names of [[], ...subfolders]) {
        await callSidecar(`${service}.mkdir`, { ...params, path: pathOf(names) }, conn.id);
        checkStop();
      }
      return true;
    },
    upload: ({ path, relativePath }) => ({
      method: `${service}.upload`,
      params: { ...params, path: pathOf(relativePath), source: path, overwrite: false },
      connectionId: conn.id,
    }),
  };
}

function inObjectStore(service: ObjectStoreType, conn: Connection, prefix: string, name: string): NewFolder {
  const root = `${prefix}${name}`;
  const params = connExtras(conn);
  return {
    place: objectUri(conn, root),
    keepsEmptyFolders: false,
    create: async (_subfolders, checkStop) => {
      // A list with the prefix of the new folder itself does not show the marker of an empty folder.
      const { folders, objects } = await callSidecar<ObjectPage>(
        `${service}.list`, { ...params, prefix, startsWith: `${name}/` }, conn.id);
      checkStop();
      return folders.length + objects.length === 0;
    },
    upload: ({ path, relativePath }) => ({
      method: `${service}.upload`,
      params: { ...params, key: [root, ...relativePath.map(remoteName)].join("/"), source: path, overwrite: false },
      connectionId: conn.id,
    }),
  };
}

/** Uploads a local folder to a new remote folder after a confirmation. The result is false after a stop. */
export async function uploadFolder(
  service: WritableFileSystemType | ObjectStoreType, conn: Connection, parent: string, name: string, local: LocalFolder,
  hiddenNote: string,
): Promise<boolean> {
  const { files } = local;
  const target = isObjectStore(service) ? inObjectStore(service, conn, parent, name) : inFileSystem(service, conn, parent, name);
  const note = leftOutNote("upload", local.skipped);
  if (files.length === 0 && !target.keepsEmptyFolders) {
    reportInfo(`The folder "${name}" has no files, so the app uploaded nothing.${note}`);
    return true;
  }
  const size = formatBytes(files.reduce((sum, file) => sum + file.size, 0));
  const confirmed = await confirmDialog({
    title: `Upload the folder "${name}"?`,
    message: `The app uploads ${counted(files.length, "file")} (${size}) to ${target.place}.`,
    confirmLabel: "Upload",
  });
  if (!confirmed) return true;
  const runner = createTransferRunner();
  const task = startTask(`Uploading "${name}"…`, undefined, runner.stop);
  try {
    if (!await target.create(local.folders, runner.checkStop)) {
      reportError(`${target.place} already exists.`);
      return true;
    }
    const label = `Uploading ${counted(files.length, "file")} from "${name}"…`;
    const outcome = await transferFiles({ files, label, runner, task, callOf: target.upload });
    const done = `Uploaded ${counted(outcome.complete, "file")} to ${target.place}`;
    const isSent = outcome.complete > 0 || files.length === 0;
    reportOutcome({
      action: "upload", subject: `"${name}"`, count: files.length, done, note: isSent ? note + hiddenNote : note,
    }, outcome);
    return !outcome.stopped;
  } catch (e) {
    reportTransferError(`upload of "${name}"`, e);
    return !stoppedFrom(e);
  } finally {
    endTask(task);
    void queryClient.invalidateQueries({ queryKey: [conn.id, `${service}.list`] });
  }
}
