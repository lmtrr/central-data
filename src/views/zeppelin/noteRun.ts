import { reportError, reportInfo } from "../../status";
import type { formEdits } from "../../zeppelin/forms";
import { hasCode } from "../../zeppelin/directive";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import { isDisabled } from "./CellStatus";
import { WAIT_FOR_RUN } from "./messages";
import type { Notebook } from "./notebook";
import type { createNoteForms } from "./noteForms";
import type { createNoteInterpreters, DefaultGroup } from "./noteInterpreters";
import type { RunStatus } from "./runStatus";
import type { ServerTextCheck } from "./serverText";

const NOTE_CHANGED_DURING_SAVE = "The notebook changed during save. Check the cells before running again.";

interface PlannedCell { id: string; text: string; disabled: boolean }

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  configs: ReturnType<typeof createCellConfigs>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  noteForms: ReturnType<typeof createNoteForms>;
  forms: ReturnType<typeof formEdits>;
  serverText: ServerTextCheck;
  status: RunStatus;
  /** Gives a function that tells if the user stopped the runs after this moment. */
  watchStop: () => () => boolean;
}

/** Runs the complete note with one request. */
export function createNoteRun(notebook: Notebook, options: Options) {
  const { noteId, api, cells, editor, select } = notebook;
  const { edits, configs, interpreters, noteForms, forms, serverText, status, watchStop } = options;
  let isSubmitting = false;
  let submission: Promise<unknown> | undefined;

  function planCells(): PlannedCell[] {
    const plan = cells().map(p => ({ id: p.id, text: editor(p.id)?.text() ?? p.text ?? "", disabled: isDisabled(p) }));
    status.setRunAllCells(new Map(
      cells().filter((p, i) => !plan[i].disabled && hasCode(plan[i].text, p.config)).map(p => [p.id, p])));
    return plan;
  }

  const isAsPlanned = (current: ZeppelinParagraph[], plan: PlannedCell[]) =>
    current.length === plan.length && plan.every(({ id, text, disabled }, i) =>
      current[i].id === id && (current[i].text ?? "") === text && (editor(id)?.text() ?? text) === text &&
      isDisabled(current[i]) === disabled);

  // The run of a note cannot send form values. The server would use the saved values.
  function refusesChangedForms() {
    const index = cells().findIndex(p => !isDisabled(p) && forms.isChanged(p));
    if (index < 0) return false;
    select(cells()[index].id);
    reportInfo(`Run all did not start. Cell ${index + 1} has changed form values. ` +
      "Run this cell first, or set the old values again.");
    return true;
  }

  async function savesAll(plan: PlannedCell[], texts: string[], isStopped: () => boolean) {
    await configs.settled();
    if (!await interpreters.isSettled(texts) || !await noteForms.save()) return false;
    const saved = await Promise.all(plan.map(p => edits.flush(p.id)));
    if (isStopped()) return false;
    if (status.running()) {
      reportInfo(WAIT_FOR_RUN);
      return false;
    }
    if (saved.every(Boolean) && !edits.dirtyIds().size) return true;
    reportInfo("Run all did not start. Save or resolve the edited cells first.");
    return false;
  }

  async function submit(plan: PlannedCell[], isStopped: () => boolean) {
    const texts = plan.filter(p => !p.disabled).map(p => p.text);
    if (!await savesAll(plan, texts, isStopped)) return;
    const before = interpreters.defaultGroup();
    const known = interpreters.groups();
    let serverDefault: DefaultGroup;
    const readCells = async () => {
      const read = await interpreters.readNote();
      serverDefault = read.group;
      return read.cells;
    };
    if (!await serverText.ofCells(readCells, NOTE_CHANGED_DURING_SAVE) || isStopped()) return;
    if (!isAsPlanned(cells(), plan)) return reportInfo(NOTE_CHANGED_DURING_SAVE);
    if (refusesChangedForms()) return;
    const started = Date.now();
    submission = api("zeppelin.note.runAll", { noteId });
    if (!serverDefault) void interpreters.checkDefault(texts, submission);
    await submission;
    submission = undefined;
    interpreters.tellChangedDefault(texts, before, serverDefault, known);
    if (isStopped()) return;
    status.awaitRun(started, plan.filter(p => !p.disabled).map(p => p.id));
    await status.readFirstJobs();
  }

  async function run() {
    isSubmitting = true;
    try {
      await submit(planCells(), watchStop());
    } catch (e) {
      reportError(e);
    } finally {
      submission = undefined;
      isSubmitting = false;
      if (!status.isAwaited()) status.setRunAllCells(new Map());
    }
  }

  return { run, isSubmitting: () => isSubmitting, submission: () => submission };
}
