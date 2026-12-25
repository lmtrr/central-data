import { createSignal } from "solid-js";
import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import { isExecuting, isTerminal, joinParagraphText, splitParagraph } from "../../zeppelin/helpers";
import type { ZeppelinParagraph, ZeppelinParagraphConfig } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { createCellRuns } from "./cellRuns";
import type { createCellVisibility } from "./cellVisibility";
import type { Notebook } from "./notebook";

const JOIN_REFUSED = "Cannot join cells that use different interpreters.";

export interface CellCopy { title: string; text: string; config?: ZeppelinParagraphConfig }

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  runs: ReturnType<typeof createCellRuns>;
  visibility: ReturnType<typeof createCellVisibility>;
  /** Puts the cursor in the new cell when its editor exists. */
  focusNew: (pid: string) => void;
  /** Removes the deleted cell from the notebook. The order is from before the deletion. */
  forget: (pid: string, order: string[]) => void;
}

/** Adds, copies, splits, joins, moves and deletes cells. */
export function createCellStructure(notebook: Notebook, { edits, runs, visibility, focusNew, forget }: Options) {
  const { noteId, api, note, setNote, cells, ids, cell: cellById, editor, select, reload, isDisposed, dropOlderReads } = notebook;
  const { drafts } = edits;
  const [inspecting, setInspecting] = createSignal(false);
  const [deleting, setDeleting] = createSignal<ReadonlySet<string>>(new Set());
  let inserting = false;
  let joining = false;
  let waitingMoves = 0;
  let lastMove: Promise<unknown> = Promise.resolve();

  async function inspect(text: string) {
    if (inspecting() || inserting || runs.isBusy()) {
      return reportInfo("Wait for the current operation to finish.");
    }
    if (text.includes("${") || text.includes(";")) return reportError("This name cannot be used in a generated cell.");
    setInspecting(true);
    try {
      const id = await api<string>("zeppelin.paragraph.add", { noteId, title: "Data explorer", text });
      if (isDisposed()) return;
      if (!id || typeof id !== "string") throw new Error("Zeppelin did not confirm the new cell.");
      const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id });
      if (isDisposed()) return;
      if (cell.id !== id || cell.text !== text || isExecuting(cell.status) || isTerminal(cell.status)) {
        throw new Error("The inspection cell changed. Check it before running.");
      }
      const n = note();
      if (n && !cellById(id)) setNote({ ...n, paragraphs: [...n.paragraphs, drafts.recover(cell)] });
      if (cellById(id)?.text !== text || edits.dirtyIds().has(id) || runs.running() || runs.queue()) {
        throw new Error("The notebook changed. Check the inspection cell before running.");
      }
      select(id);
      await runs.run(id);
    } catch (error) {
      reportError(error);
      if (!isDisposed()) reload();
    } finally {
      setInspecting(false);
    }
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

  async function moveCell(pid: string, delta: number) {
    const n = note();
    if (!n) return;
    const index = n.paragraphs.findIndex((p) => p.id === pid);
    const target = index + delta;
    if (target < 0 || target >= n.paragraphs.length) return;
    const reordered = [...n.paragraphs];
    reordered.splice(target, 0, ...reordered.splice(index, 1));
    setNote({ ...n, paragraphs: reordered });
    // A read that started before the move has the old order.
    dropOlderReads();
    const send = () => api("zeppelin.paragraph.move", { noteId, paragraphId: pid, index: target }).catch(reportError);
    // The sidecar runs requests at the same time, so a later move could arrive at the server first.
    lastMove = waitingMoves ? lastMove.then(send) : send();
    waitingMoves++;
    await lastMove;
    waitingMoves--;
    if (!waitingMoves && !isDisposed()) reload();
  }

  /** While moves wait, the order from the server is too old. */
  function inLocalOrder(serverCells: ZeppelinParagraph[]) {
    if (!waitingMoves) return serverCells;
    const places = new Map(ids().map((id, i) => [id, i]));
    const place = (p: ZeppelinParagraph) => places.get(p.id) ?? places.size;
    return serverCells.toSorted((a, b) => place(a) - place(b));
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

  async function joinCells(pid: string) {
    const ps = cells();
    const i = ps.findIndex((p) => p.id === pid);
    if (i < 0 || i + 1 >= ps.length) return;
    const [first, second] = [ps[i], ps[i + 1]].map(p => copyCell(p).text);
    if (joinParagraphText(first, second, note()?.defaultInterpreterGroup) === null) return reportInfo(JOIN_REFUSED);
    const hasResults = (ps[i + 1].results?.msg?.length ?? 0) > 0;
    if (hasResults && !(await confirmDialog({
      title: "Join cells?",
      message: "The next cell has results. The join deletes that cell and its results.",
      confirmLabel: "Join",
      danger: true,
    }))) return;
    const saved = await Promise.all([edits.flush(ps[i].id), edits.flush(ps[i + 1].id)]);
    if (isDisposed() || !saved.every(Boolean)) return;
    const a = cellById(pid);
    const b = cellById(ps[i + 1].id);
    if (!a || !b || ids()[ids().indexOf(pid) + 1] !== b.id) return;
    const pending = edits.dirtyIds();
    if (pending.has(a.id) || pending.has(b.id) || isExecuting(a.status) || isExecuting(b.status)) {
      return reportInfo("Wait for both cells to finish saving and running before joining.");
    }
    const merged = joinParagraphText(a.text ?? "", b.text ?? "", note()?.defaultInterpreterGroup);
    if (merged === null) return reportInfo(JOIN_REFUSED);
    const joinedRev = edits.rev(a.id) + 1;
    const secondRev = edits.rev(b.id);
    const unchanged = (cell: ZeppelinParagraph | undefined, expected: ZeppelinParagraph) =>
      cell?.id === expected.id && (cell.text ?? "") === (expected.text ?? "") &&
      (cell.title ?? "") === (expected.title ?? "") && !isExecuting(cell.status);
    const joined = { ...a, text: merged };
    const canDelete = () => {
      const dirty = edits.dirtyIds();
      return !isDisposed() && ids()[ids().indexOf(pid) + 1] === b.id &&
        !dirty.has(pid) && !dirty.has(b.id) && edits.rev(pid) === joinedRev && edits.rev(b.id) === secondRev &&
        unchanged(cellById(pid), joined) && unchanged(cellById(b.id), b);
    };
    const stopped = "The join stopped. Check both cells. The app did not delete the second cell.";
    try {
      editor(a.id)?.replace(merged);
      await edits.editText(a.id, merged);
      if (!canDelete()) return reportInfo(stopped);
      // REST polling can miss another writer's edits until the next notebook refresh.
      const [first, second] = await Promise.all([a.id, b.id].map(paragraphId =>
        api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId })));
      if (!canDelete() || !unchanged(first, joined) || !unchanged(second, b)) return reportInfo(stopped);
      await api("zeppelin.paragraph.delete", { noteId, paragraphId: b.id });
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
    function sameOutput(cell: ZeppelinParagraph) {
      const prior = original.get(cell.id);
      if (!prior || prior.dateStarted !== cell.dateStarted || prior.dateFinished !== cell.dateFinished) return false;
      if (prior.results === cell.results) return true;
      const before = prior.results?.msg ?? [];
      const after = cell.results?.msg ?? [];
      return prior.results?.code === cell.results?.code && before.length === after.length &&
        before.every((msg, i) => msg.type === after[i].type && msg.data === after[i].data);
    }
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
    move: moveCell,
    isMoving: () => waitingMoves > 0,
    inLocalOrder,
    joinWithNext,
    remove: deleteCell,
    isDeleting: (pid: string) => deleting().has(pid),
    clearOutputs,
  };
}
