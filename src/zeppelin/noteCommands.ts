import CopyIcon from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import ExternalLink from "lucide-solid/icons/external-link";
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
import { discardTab } from "../store";
import { noteLink, noteTabKey, openNote } from "./noteList";
import type { ZeppelinNoteInfo } from "./types";

/** The full path with one slash at the start. Some servers give a path without it. */
const absolutePath = (note: ZeppelinNoteInfo) => `/${(note.path ?? note.name).replace(/^\/+|\/+$/g, "")}`;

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
    const { save } = await import("@tauri-apps/plugin-dialog");
    const dest = await save({ defaultPath: `${name}.zpln` });
    if (!dest) return;
    const { removedValues } = await runTask(`Exporting "${name}"…`, () => callSidecar<{ removedValues: number }>(
      "zeppelin.note.export", { ...noteParams(conn, note), dest }, conn.id));
    reportSuccess(savedNoteMessage(dest, removedValues));
  } catch (e) {
    reportError(e);
  }
}

async function renameNote(conn: Connection, note: ZeppelinNoteInfo) {
  const oldPath = absolutePath(note);
  const path = await promptDialog({
    title: "Rename note",
    message: "Enter the new path of the note.",
    initialValue: oldPath,
    confirmLabel: "Rename",
    problem: (path) => (!path || path.endsWith("/") ? "Enter a path that ends with the name of the note." : null),
  });
  if (path === null || path === oldPath) return;
  try {
    await callSidecar("zeppelin.note.rename", { ...noteParams(conn, note), path }, conn.id);
    announceChange(conn);
  } catch (e) {
    reportError(e);
  }
}

async function deleteNote(conn: Connection, note: ZeppelinNoteInfo) {
  const confirmed = await confirmDialog({
    title: `Delete "${lastName(note)}"?`,
    message: "The note is deleted on the Zeppelin server.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  try {
    await callSidecar("zeppelin.note.delete", noteParams(conn, note), conn.id);
    discardTab(noteTabKey(conn.id, note.id));
    announceChange(conn);
  } catch (e) {
    reportError(e);
  }
}

/** The commands of one note, for the tree and for the list of notes. */
export function noteCommands(conn: Connection, note: ZeppelinNoteInfo): MenuItem[] {
  return [
    { label: "Open", icon: FolderOpen, onClick: () => openNote(conn, note) },
    { label: "Open in Browser", icon: ExternalLink, onClick: () => void openLink(noteLink(conn, note.id)) },
    { label: "", separator: true },
    { label: "Rename or Move…", icon: PencilLine, onClick: () => void renameNote(conn, note) },
    { label: "Copy Link", icon: Link, onClick: () => copyOrReport(noteLink(conn, note.id)) },
    { label: "Copy Note Path", icon: CopyIcon, onClick: () => copyOrReport(absolutePath(note)) },
    { label: "Copy Note ID", icon: Hash, onClick: () => copyOrReport(note.id) },
    { label: "", separator: true },
    { label: "Save to Disk…", icon: Download, onClick: () => void saveNote(conn, note) },
    { label: "Delete…", icon: Trash, danger: true, onClick: () => void deleteNote(conn, note) },
  ];
}
