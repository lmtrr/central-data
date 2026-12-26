import { copyText } from "../contextmenu";
import { connExtras } from "../connections/params";
import type { Connection, ObjectStoreType } from "../connections/types";
import { deleteItems } from "../deleteItems";
import { confirmDialog, promptDialog } from "../dialogs";
import { dragOut, type DraggableFile } from "../dragout";
import { remoteName, renamedTo } from "../fileNames";
import { downloadObjectFolder, downloadObjects } from "../folderDownload";
import { counted, formatTime } from "../format";
import { replacePinnedFolder } from "../pinnedFolders";
import { callSidecar } from "../sidecar";
import { reportError, reportInfo, reportSuccess, runTask } from "../status";
import { deleteFolder, downloadFile, type TransferCall } from "../transfer";
import { parentPrefix, type ObjectEntry } from "./objectFolder";
import { objectStore, objectUri } from "./objectStores";
import { queryClient } from "./spark/query";

const FOLDER_DELETE_NOTE = " The delete of a folder deletes all objects whose key starts with its path.";
const INVALID_NAME = 'A name cannot be empty, "." or "..", and cannot contain /';

function nameProblem(name: string): string | null {
  return ["", ".", ".."].includes(name) || name.includes("/") ? INVALID_NAME : null;
}

/** The transfers and the changes of an object store. The prefix is the open folder. */
export function objectChanges(
  service: ObjectStoreType, conn: () => Connection, prefix: () => string, entries: () => ObjectEntry[],
) {
  const store = objectStore(service);

  const downloadOf = (entry: ObjectEntry): Omit<DraggableFile, "name"> =>
    ({ method: `${service}.download`, params: { ...connExtras(conn()), key: entry.key }, connectionId: conn().id });
  const download = (entry: ObjectEntry) => (entry.folder
    ? downloadObjectFolder(service, conn(), { name: entry.name, path: entry.key })
    : downloadFile(entry.name, downloadOf(entry)));

  function downloadSeveral(rows: ObjectEntry[]) {
    const items = (folder: boolean) => rows.filter((e) => e.folder === folder).map(({ name, key }) => ({ name, path: key }));
    return downloadObjects(service, conn(), { folders: items(true), files: items(false) });
  }

  const reload = () => void queryClient.invalidateQueries({ queryKey: [conn().id, `${service}.list`] });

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
      title: `New folder in ${objectUri(conn(), parent)}`, confirmLabel: "Create", placeholder: "Name",
      problem: (value) => newNameProblem(remoteName(value), true),
    });
    if (answer === null) return;
    const name = remoteName(answer);
    await change(`${service}.mkdir`, { key: `${parent}${name}/` }, `Creating "${name}"…`, `Created "${name}"`);
  }

  async function remove(entry: ObjectEntry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.name}"?`,
      message: `${entry.folder ? `The app deletes all objects whose key starts with ${entry.key}` : `The app deletes ${entry.key}`} ${store.deleteNote(store.root(conn()))}`,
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
      note: `${store.deleteNote(store.root(conn()))}${folderNote}`,
      connectionId: conn().id,
      listMethod: `${service}.list`,
    });
  }

  async function copyLink(entry: ObjectEntry) {
    try {
      const { url, keysEnd } = await callSidecar<{ url: string; keysEnd?: string }>(`${service}.link`, { ...connExtras(conn()), key: entry.key }, conn().id);
      await copyText(url);
      const time = keysEnd ? `until ${formatTime(keysEnd)}. Then your AWS login ends` : "for one hour";
      reportInfo(`Copied a link to "${entry.name}". Each person with the link can read the file ${time}.`);
    } catch (e) {
      reportError(e);
    }
  }

  function dragEntry(entry: ObjectEntry, event: DragEvent) {
    event.preventDefault();
    if (entry.folder) return;
    dragOut({ name: entry.name, ...downloadOf(entry) });
  }

  return { download, downloadSeveral, rename, createFolder, remove, removeSeveral, copyLink, dragEntry };
}
