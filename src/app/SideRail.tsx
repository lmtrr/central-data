import { Show, type JSX } from "solid-js";
import CircleHelp from "lucide-solid/icons/circle-question-mark";
import Compass from "lucide-solid/icons/compass";
import Database from "lucide-solid/icons/database";
import NotebookPen from "lucide-solid/icons/notebook-pen";
import SettingsIcon from "lucide-solid/icons/settings";
import { showShortcuts } from "../components/ShortcutsDialog";
import { setFallbackMenu } from "../contextmenu";
import { openLink } from "../links";
import { showSidebar, sidebarMode, type SidebarMode } from "../sidebar";
import { state } from "../store";
import { openSettingsTab } from "../tabs";

const README_URL = "https://github.com/lmtrr/central-data";

function PanelButton(props: { mode: SidebarMode; label: string; children: JSX.Element }) {
  const active = () => state.sidebarVisible && sidebarMode() === props.mode;
  return (
    <button
      class={`rail-btn ${active() ? "active" : ""}`}
      title={props.label}
      aria-label={props.label}
      aria-pressed={active()}
      onClick={() => showSidebar(props.mode)}
    >
      {props.children}
    </button>
  );
}

export default function SideRail() {
  const hasZeppelin = () => state.connections.some((c) => c.type === "zeppelin");

  return (
    <nav class="rail" aria-label="Tool windows">
      <PanelButton mode="connections" label="Explorer"><Compass /></PanelButton>
      <Show when={hasZeppelin()}>
        <PanelButton mode="notebooks" label="Notebooks"><NotebookPen /></PanelButton>
        <PanelButton mode="databases" label="Databases"><Database /></PanelButton>
      </Show>
      <div class="rail-spacer" />
      <button class="rail-btn" title="Settings" aria-label="Settings" onClick={openSettingsTab}><SettingsIcon /></button>
      <button class="rail-btn" title="Help" aria-label="Help" aria-haspopup="menu" onClick={(e) => {
        const { right, bottom } = e.currentTarget.getBoundingClientRect();
        setFallbackMenu({ x: right, y: bottom, opener: e.currentTarget, items: [
          { label: "Keyboard Shortcuts", accelerator: "CmdOrCtrl+/", onClick: showShortcuts },
          { label: "User Guide", onClick: () => void openLink(README_URL) },
        ] });
      }}><CircleHelp /></button>
    </nav>
  );
}
