import { createMemo, For, Show } from "solid-js";
import { isExecuting } from "../../zeppelin/runState";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const PERCENT_MAX = 100;
/** A mark is at the middle of the place of its cell. */
const MIDDLE = 0.5;

function markClass({ status }: ZeppelinParagraph): string {
  if (status === "ERROR") return "error";
  return isExecuting(status) ? "running" : "";
}

/** The marks of the failed and the running cells at the edge of the note. */
export default function OverviewRuler(props: { cells: ZeppelinParagraph[]; select: (pid: string) => void }) {
  const marks = createMemo(() => props.cells
    .map((cell, i) => ({ pid: cell.id, top: ((i + MIDDLE) / props.cells.length) * PERCENT_MAX, state: markClass(cell) }))
    .filter((mark) => mark.state));
  return (
    <Show when={marks().length > 0}>
      <div class="pg-ruler">
        <For each={marks()}>
          {(mark) => <div class={`pg-mark ${mark.state}`} style={{ top: `${mark.top}%` }} onClick={() => props.select(mark.pid)} />}
        </For>
      </div>
    </Show>
  );
}
