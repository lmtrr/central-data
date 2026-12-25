import { createEffect, onCleanup, untrack } from "solid-js";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { invalidateIndex } from "../../zeppelin/indexEvents";
import type { ZeppelinNote } from "../../zeppelin/types";
import { cachedQuery, queryClient } from "../spark/query";
import type { RevSnapshot } from "./cellEdits";

const INDEX_CHANGES = /^zeppelin\.paragraph\.(add|update|move|delete)$/;
const NOTE_CHANGES = /^zeppelin\.(paragraph\.(add|update|move|delete|config)|live\.(defaultInterpreter|noteParams))$/;

/** One answer of the server, with the state of the edits at the start of the request. */
interface NoteAnswer { note: ZeppelinNote; atStart: RevSnapshot; revision: number }

interface Options {
  conn: () => Connection;
  noteId: string;
  isDisposed: () => boolean;
  editsNow: () => RevSnapshot;
  revisionNow: () => number;
  /** The second parameter is false for a note that comes from the cache. */
  onNote: (answer: NoteAnswer, isFromServer: boolean) => void;
  onError: (message: string, reason: unknown) => void;
}

/** Sends the requests of a note, and reads the note. The cached note goes away when a request changed the note. */
export function createNoteRead({ conn, noteId, isDisposed, editsNow, revisionNow, onNote, onError }: Options) {
  const connection = conn().id;
  const key = [connection, "zeppelin.note.get", { noteId }];
  let hasRead = false;
  let hasChanged = false;

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    const result = callSidecar<T>(method, { url: conn().url, ...connExtras(conn()), ...extra }, connection);
    if (NOTE_CHANGES.test(method)) trackChange(result);
    if (!INDEX_CHANGES.test(method)) return result;
    return result.then((value) => {
      invalidateIndex(connection);
      return value;
    });
  }

  function trackChange(request: Promise<unknown>) {
    hasChanged = true;
    const ended = () => { if (isDisposed()) dropCachedNote(); };
    void request.then(ended, ended);
  }

  /** Stops the running reads too, because their answers can be old. Another open view reads the note again. */
  function dropCachedNote() {
    queryClient.removeQueries({ queryKey: key, type: "inactive" });
    void queryClient.resetQueries({ queryKey: key });
  }

  /** Starts to use the note. The other modules of the note must exist before this. */
  function start() {
    // Solid runs cleanups in reverse order. This one must run after the cleanup of the query, which is still active before that.
    onCleanup(() => { if (hasChanged) dropCachedNote(); });

    const query = cachedQuery<NoteAnswer>(() => key, async () => {
      const atStart = editsNow();
      const revision = revisionNow();
      const note = await api<ZeppelinNote>("zeppelin.note.get", { noteId });
      hasRead = true;
      return { note, atStart, revision };
    }, 0);

    createEffect(() => {
      const answer = query.data();
      if (!answer) return;
      const isNote = answer.note?.id === noteId && Array.isArray(answer.note.paragraphs);
      if (!isNote) return onError("The server did not return the requested notebook.", undefined);
      untrack(() => onNote(answer, hasRead));
    });
    createEffect(() => {
      const message = query.error();
      if (message) onError(message, query.reason());
    });
  }

  return { api, start, reload: () => void queryClient.invalidateQueries({ queryKey: key }) };
}
