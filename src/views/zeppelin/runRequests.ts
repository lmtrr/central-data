import { batch } from "solid-js";
import type { formEdits, FormValues } from "../../zeppelin/forms";
import { isExecuting, isTerminal } from "../../zeppelin/runState";
import { usesNoteDefault } from "../../zeppelin/interpreters";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";
import type { createNoteInterpreters } from "./noteInterpreters";
import type { RunStatus } from "./runStatus";

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  forms: ReturnType<typeof formEdits>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  status: RunStatus;
}

/** Sends the runs of cells, and separates them from the runs of other clients. */
export function createRunRequests(notebook: Notebook, { edits, forms, interpreters, status }: Options) {
  const { noteId, api, cell: cellById, patchCell, dropOlderReads } = notebook;
  // The cells that this app started and that did not end yet. Run all has its own list.
  const ownRuns = new Set<string>();

  function takeSentForms(pid: string, params: FormValues) {
    const cell = cellById(pid);
    if (!cell) return;
    // A read that started before the run can have the old values.
    dropOlderReads();
    batch(() => {
      patchCell({ id: pid, settings: { ...cell.settings, params } });
      forms.accepted(cell, params);
    });
  }

  function post(pid: string): Promise<unknown> {
    const cell = cellById(pid);
    const params = cell && forms.params(cell);
    ownRuns.add(pid);
    const request = api("zeppelin.paragraph.run", { noteId, paragraphId: pid, ...(params && { params }) });
    edits.saveAfter(pid, request);
    return request.then(() => { if (params) takeSentForms(pid, params); }, (e) => {
      ownRuns.delete(pid);
      throw e;
    });
  }

  /** The other client can have changed the default before it started the run. */
  function checkOtherRun(cell: ZeppelinParagraph) {
    const { id, text } = cell;
    const starts = isExecuting(cell.status) && !isExecuting(cellById(id)?.status);
    const isOwn = ownRuns.has(id) || status.runAllCells().has(id);
    if (isTerminal(cell.status)) ownRuns.delete(id);
    if (starts && !isOwn && usesNoteDefault(text ?? "")) interpreters.checkAfterOtherRun();
  }

  return {
    post,
    checkOtherRun,
    /** A run can end while there is no live connection. */
    forgetOwn: () => ownRuns.clear(),
  };
}

export type RunRequests = ReturnType<typeof createRunRequests>;
