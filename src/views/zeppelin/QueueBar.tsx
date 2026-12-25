import { Show } from "solid-js";
import { counted } from "../../format";
import { reportInfo } from "../../status";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellRuns } from "./cellRuns";
import type { createCellSelection } from "./cellSelection";
import type { CellCopy } from "./cellStructure";
import type { Notebook } from "./notebook";

type Runs = ReturnType<typeof createCellRuns>;

/** Tells that a queue of an earlier session ended without an answer. */
export function QueueWarning(props: { notebook: Notebook; runs: Runs }) {
  const { note, cell, select } = props.notebook;
  const { interrupted, forgetInterrupted } = props.runs;
  return (
    <Show when={note() && interrupted()}>{id => <div class="note-nav-controls run-queue">
      A previous queue lost confirmation. Check the last submission before running again.
      <Show when={cell(id())}>
        <button onClick={() => select(id())}>Review last submission</button>
      </Show>
      <button onClick={forgetInterrupted}>Dismiss queue warning</button>
    </div>}</Show>
  );
}

interface Props {
  notebook: Notebook;
  runs: Runs;
  selection: ReturnType<typeof createCellSelection>;
  copy: (cell: ZeppelinParagraph) => CellCopy;
}

/** The running queue, or the actions for the marked cells. */
export default function QueueBar(props: Props) {
  const { note, select } = props.notebook;
  const { queue, runCells, stopQueue } = props.runs;
  const { markedCells, clear, saved, save, restore, setCopies } = props.selection;

  function copyMarked() {
    const copies = markedCells().map(props.copy);
    setCopies(copies);
    reportInfo(`Copied ${counted(copies.length, "cell")}. Choose Paste Below in this notebook.`);
  }

  return (
    <Show when={queue() || markedCells().length || (note() && saved().length)}>
      <div class="note-nav-controls run-queue">
        <Show when={!queue() && saved().length}>
          <button onClick={restore}>Restore selection ({saved().length})</button>
          <button onClick={() => save([])}>Forget selection</button>
        </Show>
        <Show when={queue()} fallback={
          <Show when={markedCells().length}>
            <button onClick={() => void runCells(markedCells())}>Run selected ({markedCells().length})</button>
            <button onClick={() => save(markedCells().map(cell => cell.id))}>Save selection</button>
          </Show>
        }>{job => <>
          <span role="status">Queue {job().index + 1} / {job().total}</span>
          <button onClick={() => select(job().id)}>Go to cell</button>
          <button onClick={stopQueue}>Stop queue</button>
        </>}</Show>
        <Show when={markedCells().length}>
          <button onClick={copyMarked}>Copy selected</button>
          <button onClick={clear}>Clear selection</button>
        </Show>
      </div>
    </Show>
  );
}
