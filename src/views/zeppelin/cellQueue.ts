import { createSignal, onCleanup } from "solid-js";
import { counted } from "../../format";
import { reportError, reportInfo, reportSuccess } from "../../status";
import { watchRun } from "../../zeppelin/execution";
import { hasCode } from "../../zeppelin/directive";
import { is404 } from "../../zeppelin/errors";
import { isExecuting } from "../../zeppelin/runState";
import { changesWithDefault, usesNoteDefault } from "../../zeppelin/interpreters";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import { isDisabled } from "./CellStatus";
import type { Notebook } from "./notebook";
import type { createNoteForms } from "./noteForms";
import type { createNoteInterpreters, DefaultGroup } from "./noteInterpreters";
import { createQueueMemory } from "./queueMemory";
import type { RunRequests } from "./runRequests";
import type { RunStatus } from "./runStatus";
import type { ServerTextCheck } from "./serverText";

const CELL_CHANGED = "Queue stopped. A cell changed or could not be saved.";
const ENDS: Record<string, string> = {
  ERROR: "The cell failed.",
  ABORT: "The run of the cell was stopped.",
  UNKNOWN: "The server did not tell how the run ended.",
};

interface Queue { index: number; total: number; id: string; planned: ReadonlySet<string> }
interface PlannedCell { id: string; text: string }
interface QueueStart { layout: string[]; default: DefaultGroup }
/** The reason that the next cell cannot run. Without a message, the user knows the reason. */
interface Block { message?: string }

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  configs: ReturnType<typeof createCellConfigs>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  noteForms: ReturnType<typeof createNoteForms>;
  serverText: ServerTextCheck;
  requests: RunRequests;
  status: RunStatus;
}

/** Runs chosen cells one after the other. A cell that fails or changes stops the queue. */
export function createCellQueue(notebook: Notebook, options: Options) {
  const { noteId, tabKey, api, ids, cell: cellById, editor, patchCell, isDisposed, readRevision } = notebook;
  const { edits, configs, interpreters, noteForms, serverText, requests, status } = options;
  const { groups, defaultGroup } = interpreters;

  const { interrupted, checkpoint } = createQueueMemory(tabKey);
  const [queue, setQueue] = createSignal<Queue>();
  let watcher: ReturnType<typeof watchRun> | undefined;
  let submission: Promise<unknown> | undefined;
  let stopping = false;
  const isStopped = () => stopping || isDisposed();

  onCleanup(() => {
    stopping = true;
    watcher?.cancel();
  });

  /** Saves the cell and reads what other clients changed. */
  async function prepare({ id, text }: PlannedCell, start: QueueStart): Promise<Block | undefined> {
    await configs.settled(id);
    if (!await edits.flush(id)) return { message: CELL_CHANGED };
    if (!await serverText.ofCell(id, CELL_CHANGED)) return {};
    if (!stopping && start.default && usesNoteDefault(text)) await interpreters.updateDefault();
  }

  function findChange([{ id, text }, ...later]: PlannedCell[], start: QueueStart): Block | undefined {
    if ([text, ...later.map(p => p.text)].some(t => changesWithDefault(t, start.default, defaultGroup(), groups()))) {
      return { message: `Queue stopped. The default interpreter of the note changed to ${defaultGroup()}.` };
    }
    const cell = cellById(id);
    const isSame = ids() === start.layout && cell && !edits.drafts.has(id) && (cell.text ?? "") === text &&
      !isDisabled(cell) && !isExecuting(cell.status);
    return isSame ? undefined : { message: CELL_CHANGED };
  }

  async function checkRun(id: string) {
    const current = watcher;
    const revision = readRevision();
    const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id });
    if (p.id !== id) throw new Error("The server returned another cell.");
    if (current === watcher && !stopping && revision === readRevision()) {
      patchCell({ id, status: p.status, settings: p.settings, results: p.results, dateUpdated: p.dateUpdated, dateStarted: p.dateStarted, dateFinished: p.dateFinished });
    }
    return p;
  }

  /** Runs one cell and gives the status at its end. */
  async function runCell(id: string): Promise<string> {
    watcher = watchRun(cellById(id)!, () => checkRun(id));
    checkpoint(id);
    submission = requests.post(id);
    await submission;
    submission = undefined;
    watcher.accepted();
    const end = await watcher.promise;
    if (!isStopped() && end !== "UNKNOWN") checkpoint();
    return end;
  }

  async function runPlan(plan: PlannedCell[], layout: string[], notifyEnd: (status: string) => void) {
    const planned = new Set(plan.map(p => p.id));
    setQueue({ index: 0, total: plan.length, id: plan[0].id, planned });
    if (!await interpreters.isSettled(plan.map(p => p.text)) || !await noteForms.save()) return;
    const start = { layout, default: defaultGroup() };
    for (const [index, { id }] of plan.entries()) {
      if (ids() !== layout) {
        notifyEnd("ABORT");
        return reportInfo("Queue stopped. The notebook order changed.");
      }
      setQueue({ index, total: plan.length, id, planned });
      const refusal = await prepare(plan[index], start);
      if (isStopped()) return;
      const block = refusal ?? findChange(plan.slice(index), start);
      if (block) {
        notifyEnd("ABORT");
        if (block.message) reportInfo(block.message);
        return;
      }
      const end = await runCell(id);
      if (isStopped()) return;
      if (end !== "FINISHED") {
        // The watcher also stops when another user removes the cell.
        if (cellById(id)) notifyEnd(end);
        return reportError(`Queue stopped at cell ${ids().indexOf(id) + 1}. ${ENDS[end] ?? ENDS.UNKNOWN}`);
      }
      watcher = undefined;
    }
    reportSuccess(`Finished ${counted(plan.length, "cell")}`);
    notifyEnd("FINISHED");
  }

  async function run(chosen: ZeppelinParagraph[]) {
    const plan = chosen.filter(p => !isDisabled(p))
      .map(p => ({ id: p.id, text: editor(p.id)?.text() ?? p.text ?? "", config: p.config }))
      .filter(p => hasCode(p.text, p.config));
    if (!plan.length) return reportInfo("No enabled cells with code to run.");
    if (plan.some(p => edits.drafts.reviews().has(p.id))) return reportInfo("Resolve the selected drafts first.");
    const started = Date.now();
    const notifyEnd = (end: string) => status.tellRunEnd({ title: status.noteTitle(), status: end, started });
    stopping = false;
    try {
      await runPlan(plan, ids(), notifyEnd);
    } catch (error) {
      if (!isStopped() && !is404(error)) notifyEnd("ERROR");
      reportError(error);
    } finally {
      watcher?.cancel();
      watcher = undefined;
      submission = undefined;
      setQueue(undefined);
    }
  }

  return {
    current: queue,
    interrupted,
    checkpoint,
    run,
    has: (pid: string) => !!queue()?.planned.has(pid),
    isAt: (pid: string) => queue()?.id === pid,
    submission: () => submission,
    /** Starts no more cells. */
    stop() { stopping = true; },
    /** The queue waits for the end of a run on the server. */
    isWaiting: () => !!watcher,
    stopWaiting: () => watcher?.cancel(),
    observeCell: (p: ZeppelinParagraph) => watcher?.observe(p),
    observeNote(all: ZeppelinParagraph[]) {
      const queued = queue();
      if (!queued || !watcher) return;
      const current = all.find(p => p.id === queued.id);
      if (current) watcher.observe(current);
      else watcher.cancel();
    },
  };
}
