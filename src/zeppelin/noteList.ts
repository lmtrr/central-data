import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { keepRecentNotes, openTab, setTabTitle } from "../store";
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

const NOTE_LINK = /^\/(?:\?[^#]*)?#\/notebook\/([^/?]+)/;

/** Finds the id of the note in a link of the Zeppelin web page, for example http://zeppelin:8080/#/notebook/2ABC. */
export function noteIdOfLink(conn: Connection, link: string): string | undefined {
  const base = conn.url?.replace(/\/+$/, "").toLowerCase();
  if (!base || !link.toLowerCase().startsWith(base)) return undefined;
  return link.slice(base.length).match(NOTE_LINK)?.[1];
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
