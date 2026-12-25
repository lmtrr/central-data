import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { promptDialog } from "../../dialogs";
import { callSidecar } from "../../sidecar";
import { reportError } from "../../status";
import { openNote } from "../../zeppelin/noteList";
import type { NoteLists } from "./noteLists";

export const ROOT_FOLDER = "";

const cleanName = (text: string) => text.trim().replace(/^\/+|\/+$/g, "");

/** Asks for a name, makes the note in the folder and opens it. */
export async function createNote(notes: NoteLists, conn: Connection, folder: string) {
  const answer = await promptDialog({
    title: "New note", placeholder: "Note name", confirmLabel: "Create",
    problem: (text) => (cleanName(text) ? null : "Enter a name for the note."),
  });
  if (answer === null) return;
  const name = cleanName(answer);
  const path = `${folder}/${name}`;
  try {
    const id = await callSidecar<string>("zeppelin.note.create", { url: conn.url, ...connExtras(conn), path }, conn.id);
    void notes.refresh(conn);
    openNote(conn, { id, name, path });
  } catch (e) {
    reportError(e);
  }
}
