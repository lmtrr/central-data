import { trimmedUrl, withoutLogin } from "../connections/address";
import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { keepRecentNotes } from "../recentItems";
import { openTab, setTabTitle } from "../tabs";
import { NOTES_STALE_MS, queryFrom } from "../views/spark/query";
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

/** The title of a note in the list that a different view loads. This sends no request. */
export function loadedNoteTitle(conn: () => Connection, noteId: () => string): () => string | undefined {
  const notes = queryFrom<ZeppelinNoteInfo[]>(() => ({ ...noteListQuery(conn()), enabled: false }));
  return () => {
    const note = notes.data()?.find(({ id }) => id === noteId());
    return note && noteTitle(note);
  };
}

export const noteLink = (conn: Connection, noteId: string) => `${trimmedUrl(conn)}/#/notebook/${noteId}`;
/** The user sends this link to other persons, and an old saved address can have a login. */
export const sharedNoteLink = (conn: Connection, noteId: string) => withoutLogin(noteLink(conn, noteId));
export const noteTabKey = (connId: string, noteId: string) => `note:${connId}:${noteId}`;

/**
 * Applies the full note list of the server. A rename, also one in the browser, changes the title of the open tab.
 * A note that the server does not have now is no longer a recent item.
 */
export function updateNoteTabs(connId: string, notes: ZeppelinNoteInfo[]): void {
  // A server that starts can give an empty list before it reads its notes.
  if (notes.length === 0) return;
  for (const note of notes) setTabTitle(noteTabKey(connId, note.id), noteTitle(note));
  keepRecentNotes(connId, new Set(notes.map(({ id }) => id)));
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
