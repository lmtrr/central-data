import { connExtras } from "../connections/params";
import type { Connection, WritableFileSystemType } from "../connections/types";
import type { MenuItem } from "../components/PopupMenu";
import { deleteItems } from "../deleteItems";
import { confirmDialog, promptDialog } from "../dialogs";
import type { DropTarget } from "../dragdrop";
import { dragOut, type DraggableFile } from "../dragout";
import { downloadFileSystemFolder, downloadFileSystemItems } from "../folderDownload";
import { remoteName, renamedTo } from "../fileNames";
import { callSidecar } from "../sidecar";
import { replacePinnedFolder } from "../pinnedFolders";
import { reportError, reportSuccess, runTask } from "../status";
import { deleteFolder, downloadFile, type TransferCall } from "../transfer";
import { FILE_SYSTEMS, isFile, isFolder, isRealFolder, type FileEntry } from "./fileSystems";
import { queryClient } from "./spark/query";

const ROOT = "/";

export function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || ROOT;
}

const FOLDER_DELETE_NOTE = " The delete of a folder also deletes all its content.";
const LINK_DELETE_NOTE = " The delete of a link does not delete its target.";

const HIDDEN_NAME_NOTE = "The name starts with a dot, so the list hides it.";

const childPath = (folder: string, name: string) => `${folder === ROOT ? "" : folder}/${name}`;

/** The transfers and the changes of a file system. The path is the open folder. */
export function fileSystemChanges(
  service: WritableFileSystemType, conn: () => Connection, path: () => string | null, hidesDotFiles: () => boolean,
  entries: () => FileEntry[],
) {
  const rules = FILE_SYSTEMS[service];

  const downloadOf = (entry: FileEntry): Omit<DraggableFile, "name"> => ({
    method: `${service}.download`,
    params: { baseUrl: conn().url, ...connExtras(conn()), path: entry.path },
    connectionId: conn().id,
  });
  const download = (entry: FileEntry) => (isFolder(entry)
    ? downloadFileSystemFolder(service, conn(), { name: entry.pathSuffix, path: entry.path })
    : downloadFile(entry.pathSuffix, downloadOf(entry)));

  const reload = () => void queryClient.invalidateQueries({ queryKey: [conn().id, `${service}.list`] });

  async function change(action: string, params: Record<string, unknown>, label: string, done: string): Promise<boolean> {
    try {
      await runTask(label, () => callSidecar(`${service}.${action}`, { baseUrl: conn().url, ...connExtras(conn()), ...params }, conn().id));
      reportSuccess(done);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      reload();
    }
  }

  const withHiddenNote = (done: string, name: string) => (name.startsWith(".") && hidesDotFiles() ? `${done}. ${HIDDEN_NAME_NOTE}` : done);

  async function askName(folder: string, title: string, confirmLabel: string, initialValue?: string): Promise<string | null> {
    const problem = (typed: string) => {
      const name = renamedTo(typed, initialValue);
      if (name === initialValue) return null;
      if (!rules.name.pattern.test(name) || name === "." || name === "..") return rules.name.error;
      const isTaken = entries().some((e) => e.pathSuffix !== initialValue && remoteName(e.path) === remoteName(childPath(folder, name)));
      return isTaken ? `"${name}" already exists.` : null;
    };
    const answer = await promptDialog({ title, confirmLabel, initialValue, placeholder: "Name", problem });
    const name = answer === null ? initialValue : renamedTo(answer, initialValue);
    return name === undefined || name === initialValue ? null : name;
  }

  function uploadTarget(): DropTarget | null {
    const folder = path();
    return folder === null ? null : { kind: service, connId: conn().id, path: folder, hidesDotFiles: hidesDotFiles() };
  }

  async function createFolder() {
    const parent = path();
    if (parent === null) return;
    const name = await askName(parent, `New folder in ${parent}`, "Create");
    if (name) await change("mkdir", { path: childPath(parent, name) }, `Creating "${name}"…`, withHiddenNote(`Created "${name}"`, name));
  }

  async function rename(entry: FileEntry) {
    const folder = parentPath(entry.path);
    const name = await askName(folder, `Rename "${entry.pathSuffix}"`, "Rename", entry.pathSuffix);
    if (!name) return;
    const destination = childPath(folder, name);
    const renamed = await change("rename", { path: entry.path, destination },
      `Renaming "${entry.pathSuffix}"…`, withHiddenNote(`Renamed "${entry.pathSuffix}" to "${name}"`, name));
    if (renamed) replacePinnedFolder(conn().id, entry.path, destination);
  }

  async function changePermission(entry: FileEntry) {
    const answer = await promptDialog({
      title: `Change the permission of "${entry.pathSuffix}"`,
      message: `Enter an octal number, for example 644 or 755.${isFolder(entry) ? " The content of the folder does not change." : ""}`,
      confirmLabel: "Change",
      initialValue: entry.permission,
      placeholder: "Permission",
      problem: (value) => (value === entry.permission || rules.permission.pattern.test(value) ? null : rules.permission.error),
    });
    const permission = answer?.trim();
    if (permission === undefined || permission === entry.permission) return;
    await change("setPermission", { path: entry.path, permission },
      `Changing the permission of "${entry.pathSuffix}"…`, `The permission of "${entry.pathSuffix}" is now ${permission}`);
  }

  const deleteCall = (entry: FileEntry): TransferCall => ({
    method: `${service}.delete`,
    params: { baseUrl: conn().url, ...connExtras(conn()), path: entry.path, recursive: isRealFolder(entry) },
    connectionId: conn().id,
  });

  const unpin = (entry: FileEntry) => replacePinnedFolder(conn().id, entry.path, null);

  async function remove(entry: FileEntry) {
    const confirmed = await confirmDialog({
      title: `Delete "${entry.pathSuffix}"?`,
      message: rules.deleteMessage(entry),
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    const name = entry.pathSuffix;
    const done = `Deleted "${name}"`;
    // Only SFTP deletes the items of a folder one by one. The other services need only one request.
    if (service !== "sftp" || !isRealFolder(entry)) {
      if (await change("delete", deleteCall(entry).params, `Deleting "${name}"…`, done)) unpin(entry);
      return;
    }
    if (await deleteFolder(name, "item", deleteCall(entry), () => done)) unpin(entry);
    reload();
  }

  async function removeSeveral(entries: FileEntry[]) {
    const folderNote = entries.some(isRealFolder) ? FOLDER_DELETE_NOTE : "";
    const linkNote = entries.some((entry) => entry.link) ? LINK_DELETE_NOTE : "";
    await deleteItems({
      items: entries.map((entry) => ({ name: entry.pathSuffix, call: deleteCall(entry), onDeleted: () => unpin(entry) })),
      note: `${rules.deleteNote}${folderNote}${linkNote}`,
      connectionId: conn().id,
      listMethod: `${service}.list`,
    });
  }

  // The webview drag is stopped. A native drag of a promised file takes its place.
  function dragEntry(entry: FileEntry, event: DragEvent) {
    event.preventDefault();
    if (!isFile(entry)) return;
    dragOut({ name: entry.pathSuffix, ...downloadOf(entry) });
  }

  const downloadItems = (entry: FileEntry): MenuItem[] =>
    (isFile(entry) || isRealFolder(entry) ? [{ label: "Download…", onClick: () => void download(entry) }] : []);

  const changeItems = (entry: FileEntry): MenuItem[] => [
    { label: "", separator: true },
    { label: "Rename…", onClick: () => void rename(entry) },
    // The server would change the target of a link, and the list shows the permission of the link itself.
    ...(entry.link ? [] : [{ label: "Change Permission…", onClick: () => void changePermission(entry) }]),
    { label: "Delete…", danger: true, onClick: () => void remove(entry) },
  ];

  const downloadSeveral = (entries: FileEntry[]) => downloadFileSystemItems(service, conn(), entries);

  return { download, uploadTarget, createFolder, dragEntry, downloadItems, changeItems, downloadSeveral, removeSeveral };
}
