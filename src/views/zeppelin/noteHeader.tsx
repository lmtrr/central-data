import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import FastForward from "lucide-solid/icons/fast-forward";
import Paintbrush from "lucide-solid/icons/paintbrush";
import Search from "lucide-solid/icons/search";
import SettingsIcon from "lucide-solid/icons/settings";
import Square from "lucide-solid/icons/square";
import WrapText from "lucide-solid/icons/text-wrap";
import { registerBreadcrumb, registerHeaderActions, registerTabStatus, unregisterHeaderChrome } from "../../breadcrumb";
import type { cellLocations } from "./cellLocations";
import type { createCellRuns } from "./cellRuns";
import type { createCellStructure } from "./cellStructure";
import type { Notebook } from "./notebook";

const MENU_GAP = 2;

interface Options {
  /** The folders and the name of the note. */
  path: () => string[];
  runs: ReturnType<typeof createCellRuns>;
  structure: ReturnType<typeof createCellStructure>;
  locations: ReturnType<typeof cellLocations>;
  wrap: () => boolean;
  toggleWrap: () => void;
  toggleFind: () => void;
  openSettings: () => void;
  openMenu: (at: { x: number; y: number }) => void;
}

/** The buttons, the path and the status of the note in the header of the window. */
export function registerNoteHeader({ tabKey, cells, select }: Notebook, options: Options) {
  const { path, runs, structure, locations, wrap, toggleWrap, toggleFind, openSettings, openMenu } = options;
  onCleanup(() => unregisterHeaderChrome(tabKey));

  const failedIndex = createMemo(() => (runs.running() ? -1 : cells().findIndex((p) => p.status === "ERROR")));

  function openMenuBelow(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    openMenu({ x: left, y: bottom + MENU_GAP });
  }

  createEffect(() => {
    registerTabStatus(tabKey, (
      <Show when={failedIndex() >= 0}>
        <span class="note-status">
          {"Error in "}
          <a href="#" class="note-status-link" onClick={(e) => { e.preventDefault(); select(cells()[failedIndex()].id); }}>
            cell {failedIndex() + 1}
          </a>
        </span>
      </Show>
    ));
    registerHeaderActions(tabKey, (
      <>
        <button class="icon-btn run-all" title="Run all" onClick={() => void runs.runAll()}><FastForward /></button>
        <button class="icon-btn" title="Stop all" onClick={() => void runs.stopAll()}><Square /></button>
        <span class="header-sep" />
        <button class="icon-btn" title="Previous code location" disabled={!locations.canGoBack()} onClick={() => locations.travel(true)}><ArrowLeft /></button>
        <button class="icon-btn" title="Next code location" disabled={!locations.canGoForward()} onClick={() => locations.travel(false)}><ArrowRight /></button>
        <button class="icon-btn" title="Find in notebook" onClick={toggleFind}><Search /></button>
        <span class="header-sep" />
        <button class={`icon-btn ${wrap() ? "active" : ""}`} title="Soft wrap" onClick={toggleWrap}><WrapText /></button>
        <button class="icon-btn" title="Clear all outputs" onClick={() => void structure.clearOutputs()}><Paintbrush /></button>
        <button class="icon-btn" title="Dependencies and interpreter settings" onClick={openSettings}><SettingsIcon /></button>
        <button class="icon-btn" title="More" onClick={(e) => openMenuBelow(e.currentTarget)}><Ellipsis /></button>
      </>
    ));
  });
  // Each live event changes the note, and new header buttons during a click lose the click.
  createEffect(() => registerBreadcrumb(tabKey, path().map((label) => ({ label }))));
}
