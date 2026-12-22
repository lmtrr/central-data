import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { callSidecar } from "../sidecar";
import { openTab } from "../store";
import { NOTES_STALE_MS } from "../views/spark/query";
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

export function openNote(conn: Connection, note: ZeppelinNoteInfo): void {
  openTab({
    key: `note:${conn.id}:${note.id}`,
    kind: "note",
    title: noteTitle(note),
    connectionType: "zeppelin",
    connectionId: conn.id,
    noteId: note.id,
  });
}
