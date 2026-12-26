import { createSignal } from "solid-js";
import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import { isExecuting, isTerminal } from "../../zeppelin/runState";
import { joinParagraphText, splitParagraph } from "../../zeppelin/directive";
import type { ZeppelinParagraph, ZeppelinParagraphConfig } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { createCellRuns } from "./cellRuns";
import type { createCellVisibility } from "./cellVisibility";
import type { Notebook } from "./notebook";

const JOIN_REFUSED = "Cannot join cells that use different interpreters.";
const JOIN_STOPPED = "The join stopped. Check both cells. The app did not delete the second cell.";

const isSameCell = (cell: ZeppelinParagraph | undefined, expected: ZeppelinParagraph) =>
  cell?.id === expected.id && (cell.text ?? "") === (expected.text ?? "") &&
  (cell.title ?? "") === (expected.title ?? "") && !isExecuting(cell.status);

export interface CellCopy { title: string; text: string; config?: ZeppelinParagraphConfig }

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  runs: ReturnType<typeof createCellRuns>;
  visibility: ReturnType<typeof createCellVisibility>;
  /** Gives the function that puts the cursor in the new cell when its editor exists. */
  prepareFocus: () => (pid: string) => void;
  /** Removes the deleted cell from the notebook. The order is from before the deletion. */
  forget: (pid: string, order: string[]) => void;
}

function hasSameOutput(prior: ZeppelinParagraph | undefined, cell: ZeppelinParagraph): boolean {
  if (!prior || prior.dateStarted !== cell.dateStarted || prior.dateFinished !== cell.dateFinished) return false;
  if (prior.results === cell.results) return true;
  const before = prior.results?.msg ?? [];
  const after = cell.results?.msg ?? [];
  return prior.results?.code === cell.results?.code && before.length === after.length &&
    before.every((msg, i) => msg.type === after[i].type && msg.data === after[i].data);
}

/** Adds, copies, splits, joins and deletes cells. */
export function createCellStructure(notebook: Notebook, { edits, runs, visibility, prepareFocus, forget }: Options) {
  const { noteId, api, note, setNote, cells, ids, cell: cellById, editor, select, reload, isDisposed } = notebook;
  const { drafts } = edits;
  const [inspecting, setInspecting] = createSignal(false);
  const [deleting, setDeleting] = createSignal<ReadonlySet<string>>(new Set());
  let inserting = false;
  let joining = false;

  async function inspect(text: string) {
    if (inspecting() || inserting || runs.isBusy()) {
      return reportInfo("Wait for the current operation to finish.");
    }
    if (text.includes("${") || text.includes(";")) return reportError("This name cannot be used in a generated cell.");
    setInspecting(true);
    try {
      const id = await addInspection(text);
      if (!id) return;
      select(id);
      await runs.run(id);
    } catch (error) {
      reportError(error);
      if (!isDisposed()) reload();
    } finally {
      setInspecting(false);
    }
  }

  /** Adds a cell with this text and gives its ID, or null when the note closed. It throws when someone changed the cell. */
  async function addInspection(text: string): Promise<string | null> {
    const id = await api<string>("zeppelin.paragraph.add", { noteId, title: "Data explorer", text });
    if (isDisposed()) return null;
    if (!id || typeof id !== "string") throw new Error("Zeppelin did not confirm the new cell.");
    const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id });
    if (isDisposed()) return null;
    if (cell.id !== id || cell.text !== text || isExecuting(cell.status) || isTerminal(cell.status)) {
      throw new Error("The inspection cell changed. Check it before running.");
    }
    const n = note();
    if (n && !cellById(id)) setNote({ ...n, paragraphs: [...n.paragraphs, drafts.recover(cell)] });
    if (cellById(id)?.text !== text || edits.dirtyIds().has(id) || runs.running() || runs.queue()) {
      throw new Error("The notebook changed. Check the inspection cell before running.");
    }
    return id;
  }

  function copyCell(p: ZeppelinParagraph): CellCopy {
    return { title: p.title ?? "", text: editor(p.id)?.text() ?? p.text ?? "", config: copyConfig(p) };
  }

  function copyConfig(p: ZeppelinParagraph) {
    if (!p.config?.editorHide || visibility.isHidden(p, "code")) return p.config ?? undefined;
    return { ...p.config, editorHide: false };
  }

  async function insertCells(copies: CellCopy[], index?: number) {
    if (inserting || !copies.length) return false;
    inserting = true;
    const focusNew = prepareFocus();
    let count = 0;
    try {
      for (const cell of copies) {
        if (isDisposed()) return false;
        const added = await api<unknown>("zeppelin.paragraph.add", {
          noteId, ...cell, ...(index === undefined ? {} : { index: index + count }),
        });
        if (typeof added !== "string" || !added) throw new Error("Zeppelin did not return a new cell ID.");
        if (!count) focusNew(added);
        count++;
      }
      return true;
    } catch (e) {
      reportError(`Confirmed ${count} of ${copies.length} inserts. Check the notebook before retrying. ${e}`);
      return false;
    } finally {
      inserting = false;
      if (!isDisposed()) reload();
    }
  }

  async function splitCell(pid: string) {
    const cell = cellById(pid);
    const cursor = editor(pid)?.cursor();
    if (!cell || cursor === undefined || isExecuting(cell.status) || runs.queue()) return;
    const original = copyCell(cell).text;
    const parts = splitParagraph(original, cursor);
    if (!parts) return reportInfo("Place the cursor between two non-empty parts of the code.");
    if (!await edits.flush(pid) || isDisposed() || edits.dirtyIds().has(pid) || cellById(pid)?.text !== original) return;
    // Insert first. A failed insert must never cut code from the original cell.
    if (!await insertCells([{ title: "", text: parts.second, config: copyConfig(cell) }], ids().indexOf(pid) + 1)) return;
    if (isDisposed() || edits.dirtyIds().has(pid) || cellById(pid)?.text !== original || isExecuting(cellById(pid)?.status)) {
      return reportInfo("The original changed during the split. Both copies were kept.");
    }
    editor(pid)?.replace(parts.first);
    await edits.editText(pid, parts.first);
  }

  async function joinWithNext(pid: string) {
    if (joining) return;
    joining = true;
    try {
      await joinCells(pid);
    } finally {
      joining = false;
    }
  }

  const idAfter = (pid: string) => ids()[ids().indexOf(pid) + 1];

  const joinedText = (first: string, second: string) =>
    joinParagraphText(first, second, note()?.defaultInterpreterGroup);

  async function confirmJoin(second: ZeppelinParagraph) {
    if (!second.results?.msg?.length) return true;
    return confirmDialog({
      title: "Join cells?",
      message: "The next cell has results. The join deletes that cell and its results.",
      confirmLabel: "Join",
      danger: true,
    });
  }

  async function joinCells(pid: string) {
    const cell = cellById(pid);
    const next = cellById(idAfter(pid));
    if (!cell || !next) return;
    if (joinedText(copyCell(cell).text, copyCell(next).text) === null) return reportInfo(JOIN_REFUSED);
    if (!await confirmJoin(next)) return;
    const saved = await Promise.all([edits.flush(pid), edits.flush(next.id)]);
    if (isDisposed() || !saved.every(Boolean)) return;
    const first = cellById(pid);
    const second = cellById(next.id);
    if (!first || !second || idAfter(pid) !== second.id) return;
    if ([first, second].some((p) => edits.dirtyIds().has(p.id) || isExecuting(p.status))) {
      return reportInfo("Wait for both cells to finish saving and running before joining.");
    }
    const text = joinedText(first.text ?? "", second.text ?? "");
    if (text === null) return reportInfo(JOIN_REFUSED);
    await replaceWithJoined({ ...first, text }, second);
  }

  /** Tells if the notebook still has the joined cell and the second cell as the join left them. */
  function joinCheck(joined: ZeppelinParagraph, second: ZeppelinParagraph) {
    const parts = [joined, second];
    const revisions = [edits.rev(joined.id) + 1, edits.rev(second.id)];
    return () => !isDisposed() && idAfter(joined.id) === second.id && parts.every((part, i) =>
      !edits.dirtyIds().has(part.id) && edits.rev(part.id) === revisions[i] && isSameCell(cellById(part.id), part));
  }

  async function replaceWithJoined(joined: ZeppelinParagraph, second: ZeppelinParagraph) {
    const canDelete = joinCheck(joined, second);
    try {
      editor(joined.id)?.replace(joined.text!);
      await edits.editText(joined.id, joined.text!);
      if (!canDelete()) return reportInfo(JOIN_STOPPED);
      // REST polling can miss another writer's edits until the next notebook refresh.
      const onServer = await Promise.all([joined, second].map(({ id }) =>
        api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id })));
      if (!canDelete() || !isSameCell(onServer[0], joined) || !isSameCell(onServer[1], second)) return reportInfo(JOIN_STOPPED);
      await api("zeppelin.paragraph.delete", { noteId, paragraphId: second.id });
    } catch (e) {
      reportError(e);
    } finally {
      if (!isDisposed()) reload();
    }
  }

  async function clearOutputs() {
    const n = note();
    if (!n) return;
    const confirmed = await confirmDialog({
      title: "Clear all outputs?",
      message: "The results of all cells in this note are removed.",
      confirmLabel: "Clear",
      danger: true,
    });
    if (!confirmed || isDisposed()) return;
    const original = new Map(n.paragraphs.map(p => [p.id, p]));
    const sameOutput = (cell: ZeppelinParagraph) => hasSameOutput(original.get(cell.id), cell);
    if (cells().length !== original.size || !cells().every(sameOutput)) {
      return reportInfo("The notebook changed. Check the outputs before clearing them.");
    }
    try {
      await api("zeppelin.note.clear", { noteId });
      if (isDisposed()) return;
      setNote(current => current && { ...current, paragraphs: current.paragraphs.map(p =>
        sameOutput(p) ? { ...p, results: null } : p) });
    } catch (e) {
      reportError(e);
    }
  }

  function markDeleting(pid: string, pending: boolean) {
    const next = new Set(deleting());
    if (pending) next.add(pid);
    else next.delete(pid);
    setDeleting(next);
  }

  async function deleteCell(pid: string) {
    if (deleting().has(pid)) return;
    const confirmed = await confirmDialog({ title: `Delete cell ${ids().indexOf(pid) + 1}?`, confirmLabel: "Delete", danger: true });
    if (!confirmed || isDisposed() || deleting().has(pid) || !cellById(pid)) return;
    // The live event can remove the cell before the response, so keep the order from before.
    const order = ids();
    markDeleting(pid, true);
    try {
      await api("zeppelin.paragraph.delete", { noteId, paragraphId: pid });
      forget(pid, order);
    } catch (e) {
      reportError(e);
    } finally {
      markDeleting(pid, false);
      if (!isDisposed()) reload();
    }
  }

  return {
    inspecting,
    inspect,
    copy: copyCell,
    insert: insertCells,
    add: (index?: number) => insertCells([{ text: "", title: "" }], index),
    split: splitCell,
    joinWithNext,
    remove: deleteCell,
    isDeleting: (pid: string) => deleting().has(pid),
    clearOutputs,
  };
}
