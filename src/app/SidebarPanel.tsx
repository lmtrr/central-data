import { Show } from "solid-js";
import DatabaseWindow from "../components/DatabaseWindow";
import { followPointer } from "../components/pointer";
import ToolWindow from "../components/ToolWindow";
import { sidebarMode } from "../sidebar";
import { saveState, setState, state } from "../store";

// The same value as --rail-w in styles/tokens.css.
const RAIL_WIDTH = 44;
const MIN_SIDEBAR = 180;
const MAX_SIDEBAR = 480;

function startResize(e: PointerEvent & { currentTarget: HTMLElement }) {
  followPointer(e, {
    onMove: ({ clientX }) =>
      setState("toolWindowWidth", Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, clientX - RAIL_WIDTH))),
    onEnd: saveState,
  });
}

export default function SidebarPanel() {
  return (
    <Show when={state.sidebarVisible}>
      <aside class="explorer" aria-label="Sidebar" style={{ width: `${state.toolWindowWidth}px` }}>
        <Show when={sidebarMode() === "databases"} fallback={<ToolWindow />}><DatabaseWindow /></Show>
      </aside>
      <div class="splitter v" onPointerDown={startResize} />
    </Show>
  );
}
