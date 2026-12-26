import { Show } from "solid-js";
import type { CellParts } from "./cellParts";

/** The place for a new cell. The last gap has no cell below it. */
export default function CellGap(props: { index: number; parts: CellParts }) {
  const { structure, isGapVisible, showGap, notebook: { ids } } = props.parts;
  const isBetween = () => props.index > 0 && props.index < ids().length;
  return (
    <div class={`pg-gap ${isGapVisible(props.index) ? "visible" : ""}`}
      onMouseEnter={() => showGap(props.index)} onMouseLeave={() => showGap(null)}>
      <Show when={isGapVisible(props.index)}>
        <div class="pg-pill">
          <button onClick={() => void structure.add(props.index)}>+ Insert cell <span class="kbd">⌃⌥B</span></button>
          <Show when={isBetween()}>
            <button onClick={() => void structure.joinWithNext(ids()[props.index - 1])}>Join cells <span class="kbd">⇧⌘M</span></button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
