import { createMemo, createSignal, untrack, type Accessor, type Setter } from "solid-js";
import type { Connection } from "../../connections/types";
import { reportInfo } from "../../status";
import { is404 } from "../../zeppelin/errors";
import { announceChange } from "../../zeppelin/noteCommands";
import type { createCellEdits } from "./cellEdits";
import type { createCellPlaces } from "./cellPlaces";
import type { createCellRuns } from "./cellRuns";
import type { createCellStructure } from "./cellStructure";
import type { Notebook } from "./notebook";

const NOTE_GONE = "This note is not on the server now.";
const LAST_COPY_NOTE = " The cells show the last copy, and the app keeps your unsaved text.";

export const isNoteGone = (e: unknown) => is404(e) && /No such note/i.test(String(e));

interface Options {
  conn: Accessor<Connection>;
  error: Accessor<string | null>;
  setError: Setter<string | null>;
  edits: () => ReturnType<typeof createCellEdits>;
  places: () => ReturnType<typeof createCellPlaces>;
  runs: () => ReturnType<typeof createCellRuns>;
  structure: () => ReturnType<typeof createCellStructure>;
  resync: () => void;
}

/** What the notebook does when a cell or the complete note is not on the server any more. */
export function createMissingCells(notebook: Notebook, { conn, error, setError, edits, places, runs, structure, resync }: Options) {
  const { note, setNote, ids, cell } = notebook;
  const removed = new Set<string>();
  const [draftRevision, refreshDrafts] = createSignal(0);
  const isShown = () => !!error()?.startsWith(NOTE_GONE);

  // Each output of a run changes the note, so the search for drafts must not depend on the note itself.
  const isLoaded = createMemo(() => note() !== null);
  const missingDrafts = createMemo(() => {
    draftRevision();
    return isLoaded() ? edits().drafts.missing(ids()).filter(draft => !structure().isDeleting(draft.id)) : [];
  });

  function showNoteGone() {
    untrack(() => runs().endAll());
    if (untrack(isShown)) return;
    announceChange(conn());
    setError(untrack(note) ? NOTE_GONE + LAST_COPY_NOTE : NOTE_GONE);
  }

  function dropCell(pid: string) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter(p => p.id !== pid) });
  }

  function dropRemoved(pid: string) {
    dropCell(pid);
    if (!removed.has(pid)) {
      removed.add(pid);
      if (!structure().isDeleting(pid)) reportInfo("Cell was removed on the server");
    }
    resync();
  }

  /** The result is true when the error tells that the cell or the note is missing. */
  function handleError(pid: string, e: unknown): boolean {
    if (!is404(e)) return false;
    if (isNoteGone(e)) showNoteGone();
    else dropRemoved(pid);
    return true;
  }

  function discardDraft(pid: string) {
    edits().drafts.discard(pid);
    refreshDrafts(count => count + 1);
  }

  /** The user deleted the cell. `order` is the order of the cells before that. */
  function forgetDeleted(pid: string, order: string[]) {
    removed.add(pid);
    edits().dropTitleTimer(pid);
    dropCell(pid);
    const { selected, setSelected } = places();
    if (selected() === pid) {
      const index = order.indexOf(pid);
      const neighbors = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
      setSelected(neighbors.find(id => cell(id)) ?? null);
    }
    // Removing the cell closes its editor, which can write the draft again. Discard it last.
    discardDraft(pid);
  }

  return { missingDrafts, discardDraft, forgetDeleted, handleError, showNoteGone, isNoteMissing: isShown };
}
