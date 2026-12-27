import { Show } from "solid-js";
import DatabaseWindow from "../components/DatabaseWindow";
import { followPointer } from "../components/pointer";
import ToolWindow from "../components/ToolWindow";
import { DEFAULT_TOOL_WINDOW_WIDTH } from "../savedState";
import { sidebarMode } from "../sidebar";
import { saveState, setState, state } from "../store";

// The same value as --rail-w in styles/tokens.css.
const RAIL_WIDTH = 44;
const MIN_SIDEBAR = 180;
const MAX_SIDEBAR = 480;
const KEY_STEP = 20;
const KEY_DIRECTIONS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

const setWidth = (width: number) => setState("toolWindowWidth", Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, width)));

function saveWidth(width: number) {
  setWidth(width);
  saveState();
}

function startResize(e: PointerEvent & { currentTarget: HTMLElement }) {
  followPointer(e, { onMove: ({ clientX }) => setWidth(clientX - RAIL_WIDTH), onEnd: saveState });
}

function resizeWithKey(e: KeyboardEvent) {
  const direction = KEY_DIRECTIONS[e.key];
  if (!direction || e.metaKey || e.altKey || e.ctrlKey) return;
  e.preventDefault();
  saveWidth(state.toolWindowWidth + direction * KEY_STEP);
}

export default function SidebarPanel() {
  return (
    <Show when={state.sidebarVisible}>
      <aside class="explorer" aria-label="Sidebar" style={{ width: `${state.toolWindowWidth}px` }}>
        <Show when={sidebarMode() === "databases"} fallback={<ToolWindow />}><DatabaseWindow /></Show>
      </aside>
      <div
        class="splitter v"
        role="separator"
        aria-label="Resize the sidebar"
        aria-orientation="vertical"
        aria-valuenow={state.toolWindowWidth}
        aria-valuemin={MIN_SIDEBAR}
        aria-valuemax={MAX_SIDEBAR}
        tabIndex={0}
        onPointerDown={startResize}
        onDblClick={() => saveWidth(DEFAULT_TOOL_WINDOW_WIDTH)}
        onKeyDown={resizeWithKey}
      />
    </Show>
  );
}
