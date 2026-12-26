import { save } from "@tauri-apps/plugin-dialog";
import CopyIcon from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import ExternalLink from "lucide-solid/icons/external-link";
import Files from "lucide-solid/icons/files";
import FolderOpen from "lucide-solid/icons/folder-open";
import Hash from "lucide-solid/icons/hash";
import Link from "lucide-solid/icons/link";
import PencilLine from "lucide-solid/icons/pencil-line";
import Trash from "lucide-solid/icons/trash";
import { copyOrReport } from "../clipboard";
import type { MenuItem } from "../components/PopupMenu";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { confirmDialog, promptDialog } from "../dialogs";
import { NOTES_CHANGED_EVENT } from "../dragdrop";
import { openLink } from "../links";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { discardTab } from "../tabs";
import { queryClient } from "../queryClient";
import { noteLink, noteListQuery, noteTabKey, openNote, sharedNoteLink } from "./noteList";
import type { ZeppelinNoteInfo } from "./types";

/** The full path with one slash at the start. Some servers give a path without it. */
const withOneSlash = (path: string) => `/${path.replace(/^\/+|\/+$/g, "")}`;
const absolutePath = (note: ZeppelinNoteInfo) => withOneSlash(note.path ?? note.name);

const lastName = (note: ZeppelinNoteInfo) => absolutePath(note).split("/").pop()!;

const noteParams = (conn: Connection, note: ZeppelinNoteInfo) => ({ url: conn.url, ...connExtras(conn), noteId: note.id });

/** Makes the tree and the list of notes load again. */
export const announceChange = (conn: Connection) =>
  window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT, { detail: conn.id }));

function savedNoteMessage(dest: string, removedValues: number): string {
  const message = `Saved the note to ${dest}`;
  if (removedValues === 0) return message;
  const reason = removedValues === 1
    ? "1 form value, because it can be a password."
    : `${removedValues} form values, because they can be passwords.`;
  return `${message}. The file does not have ${reason}`;
}

async function saveNote(conn: Connection, note: ZeppelinNoteInfo) {
  const name = lastName(note);
  try {
    const dest = await save({ defaultPath: `${name}.zpln` });
    if (!dest) return;
    const { removedValues } = await runTask(`Exporting "${name}"…`, () => callSidecar<{ removedValues: number }>(
      "zeppelin.note.export", { ...noteParams(conn, note), dest }, conn.id));
    reportSuccess(savedNoteMessage(dest, removedValues));
  } catch (e) {
    reportError(e);
  }
}

const pathProblem = (path: string) => (!path || path.endsWith("/") ? "Enter a path that ends with the name of the note." : null);

/** The server can have the change also after a failure, for example when only the answer is lost. */
async function changeNotes(conn: Connection, change: () => Promise<void>) {
  try {
    await change();
  } catch (e) {
    reportError(e);
  } finally {
    announceChange(conn);
  }
}

const cleanName = (text: string) => text.trim().replace(/^\/+|\/+$/g, "");

/** Asks for a name, makes the note in the folder and opens it. The root folder has an empty path. */
export async function createNote(conn: Connection, folder = "") {
  const answer = await promptDialog({
    title: "New note", placeholder: "Folder/Note name", confirmLabel: "Create",
    problem: (text) => (cleanName(text) ? null : "Enter a name for the note."),
  });
  if (answer === null) return;
  const name = cleanName(answer);
  const path = `${folder}/${name}`;
  await changeNotes(conn, async () => {
    const id = await callSidecar<string>("zeppelin.note.create", { url: conn.url, ...connExtras(conn), path }, conn.id);
    openNote(conn, { id, name, path });
  });
}

async function duplicateNote(conn: Connection, note: ZeppelinNoteInfo) {
  const notes = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey) ?? [note];
  const usedPaths = new Set(notes.map(absolutePath));
  const answer = await promptDialog({
    title: "Duplicate note",
    message: "Enter the path of the copy.",
    initialValue: `${absolutePath(note)} copy`,
    confirmLabel: "Duplicate",
    // Zeppelin answers with "Internal server error" for a path that exists.
    problem: (text) => pathProblem(text) ?? (usedPaths.has(withOneSlash(text)) ? "A note with this path exists." : null),
  });
  if (answer === null) return;
  const path = withOneSlash(answer);
  await changeNotes(conn, async () => {
    const id = await callSidecar<string>("zeppelin.note.duplicate", { ...noteParams(conn, note), path }, conn.id);
    openNote(conn, { id, name: path, path });
  });
}

async function renameNote(conn: Connection, note: ZeppelinNoteInfo) {
  const oldPath = absolutePath(note);
  const path = await promptDialog({
    title: "Rename note",
    message: "Enter the new path of the note.",
    initialValue: oldPath,
    confirmLabel: "Rename",
    problem: pathProblem,
  });
  if (path === null || path === oldPath) return;
  await changeNotes(conn, async () => {
    await callSidecar("zeppelin.note.rename", { ...noteParams(conn, note), path }, conn.id);
  });
}

async function deleteNote(conn: Connection, note: ZeppelinNoteInfo) {
  const confirmed = await confirmDialog({
    title: `Delete "${lastName(note)}"?`,
    message: "The note is deleted on the Zeppelin server.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  await changeNotes(conn, async () => {
    await callSidecar("zeppelin.note.delete", noteParams(conn, note), conn.id);
    discardTab(noteTabKey(conn.id, note.id));
  });
}

/** The commands of one note, for the tree and for the list of notes. */
export function noteCommands(conn: Connection, note: ZeppelinNoteInfo): MenuItem[] {
  return [
    { label: "Open", icon: FolderOpen, onClick: () => openNote(conn, note) },
    { label: "Open in Browser", icon: ExternalLink, onClick: () => void openLink(noteLink(conn, note.id)) },
    { label: "", separator: true },
    { label: "Rename or Move…", icon: PencilLine, onClick: () => void renameNote(conn, note) },
    { label: "Duplicate…", icon: Files, onClick: () => void duplicateNote(conn, note) },
    { label: "Copy Link", icon: Link, onClick: () => copyOrReport(sharedNoteLink(conn, note.id)) },
    { label: "Copy Note Path", icon: CopyIcon, onClick: () => copyOrReport(absolutePath(note)) },
    { label: "Copy Note ID", icon: Hash, onClick: () => copyOrReport(note.id) },
    { label: "", separator: true },
    { label: "Save to Disk…", icon: Download, onClick: () => void saveNote(conn, note) },
    { label: "Delete…", icon: Trash, danger: true, onClick: () => void deleteNote(conn, note) },
  ];
}
