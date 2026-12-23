import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { openTab, setTabTitle } from "../store";
import { NOTES_STALE_MS, queryClient } from "../views/spark/query";
import type { ZeppelinNoteInfo } from "./types";

export function noteListQuery(conn: Connection) {
  return {
    queryKey: [conn.id, "zeppelin.notes"],
    queryFn: () => callSidecar<ZeppelinNoteInfo[]>(
      "zeppelin.notes", { url: conn.url, ...connExtras(conn) }, conn.id),
    staleTime: NOTES_STALE_MS,
    // The command palette reads the list from the cache, also when no view uses it for a long time.
    gcTime: Infinity,
  };
}

export function noteTitle(note: ZeppelinNoteInfo): string {
  return (note.path ?? note.name).split("/").pop() ?? note.name;
}

/** The title of a note in the lists that the app loaded before. This sends no request. */
export function loadedNoteTitle(conn: Connection, noteId: string): string | undefined {
  const notes = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey);
  const note = notes?.find(({ id }) => id === noteId);
  return note && noteTitle(note);
}

export const noteTabKey = (connId: string, noteId: string) => `note:${connId}:${noteId}`;

/** A rename, also one in the browser, changes the title of the open tab. */
export function updateNoteTabs(connId: string, notes: ZeppelinNoteInfo[]): void {
  for (const note of notes) setTabTitle(noteTabKey(connId, note.id), noteTitle(note));
}

export function openNote(conn: Connection, note: ZeppelinNoteInfo): void {
  openTab({
    key: noteTabKey(conn.id, note.id),
    kind: "note",
    title: noteTitle(note),
    connectionType: "zeppelin",
    connectionId: conn.id,
    noteId: note.id,
  });
}
