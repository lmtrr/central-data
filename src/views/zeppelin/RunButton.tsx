import { Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import Clock from "lucide-solid/icons/clock";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import Play from "lucide-solid/icons/play";
import Square from "lucide-solid/icons/square";
import X from "lucide-solid/icons/x";
import { isExecuting } from "../../zeppelin/runState";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { glyph, isDisabled } from "./CellStatus";

export default function RunButton(props: { cell: ZeppelinParagraph; index: number; toggle: () => void }) {
  // Another client can disable a cell that runs. Its button must still cancel the run.
  const isBlocked = () => isDisabled(props.cell) && !isExecuting(props.cell.status);
  return (
    <button
      class="pg-glyph"
      title={isBlocked() ? "This cell is disabled" : isExecuting(props.cell.status) ? "Cancel" : "Run cell"}
      disabled={isBlocked()}
      aria-label={`${isExecuting(props.cell.status) ? "Cancel" : "Run"} cell ${props.index + 1}`}
      onClick={(e) => { e.stopPropagation(); props.toggle(); }}
    >
      <Show when={glyph(props.cell) === "finished"}><Check size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "error"}><X size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "running"}><LoaderCircle size={14} class="spin i-state" /><Square size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "pending"}><Clock size={14} /></Show>
      <Show when={glyph(props.cell) === "ready"}><Play size={14} /></Show>
    </button>
  );
}
