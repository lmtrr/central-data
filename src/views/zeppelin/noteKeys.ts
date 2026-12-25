import type { Accessor } from "solid-js";
import { isComposingKey } from "../../composition";
import type { cellLocations } from "./cellLocations";
import type { CellParts } from "./NotebookCell";
import type { Mode } from "./NotebookNavigator";

const NAME_BEFORE = /[\p{ID_Continue}$]+$/u;
const NAME_AFTER = /^[\p{ID_Continue}$]+/u;
const ARROW_STEPS: Record<string, 1 | -1> = { ArrowUp: -1, ArrowDown: 1 };

const nameAt = (text: string, position: number) =>
  (NAME_BEFORE.exec(text.slice(0, position))?.[0] ?? "") + (NAME_AFTER.exec(text.slice(position))?.[0] ?? "");

interface Options {
  locations: ReturnType<typeof cellLocations>;
  openNavigator: (mode: Mode, symbol?: string) => void;
}

/** The place of the focus when the user presses a key. */
interface Place {
  /** The row of a collapsed cell. */
  isCollapsedRow: boolean;
  /** The frame of a cell, not a part of the cell. */
  isBlock: boolean;
  isEditor: boolean;
}

function placeOf(target: HTMLElement): Place {
  const isCollapsedRow = target.classList.contains("pcollapsed-row");
  return {
    isCollapsedRow,
    isBlock: isCollapsedRow || target.classList.contains("pblock"),
    isEditor: target.closest(".cm-editor") !== null,
  };
}

/** The keys of the notebook. */
export function createNoteKeys(parts: CellParts, { locations, openNavigator }: Options) {
  const { notebook, places, runs, structure, moves, visibility, editCode } = parts;
  const selected: Accessor<string | null> = places.selected;

  function openUsages() {
    const current = locations.current();
    const text = current && notebook.editor(current.id)?.text();
    openNavigator("Usages", text ? nameAt(text, current.cursor ?? 0) : "");
  }

  function navigatorAction(e: KeyboardEvent): (() => void) | undefined {
    if (e.altKey && e.shiftKey && e.code === "KeyU") return openUsages;
    if (!e.shiftKey || !(e.metaKey || e.ctrlKey)) return undefined;
    if (e.code === "KeyF") return () => openNavigator("Find");
    if (e.code === "KeyO") return () => openNavigator("Symbols");
    return undefined;
  }

  function moveCell(step: 1 | -1) {
    const pid = selected();
    if (!pid) return;
    void moves.move(pid, step);
    places.select(pid);
  }

  function addBelow() {
    const index = notebook.ids().indexOf(selected() ?? "");
    void structure.add(index === -1 ? undefined : index + 1);
  }

  function openCell(pid: string, { isCollapsedRow }: Place) {
    if (!isCollapsedRow) return void editCode(pid);
    const cell = notebook.cell(pid);
    if (cell) visibility.setCollapsed(cell, false);
    places.focusBlock(pid);
  }

  function cellAction(e: KeyboardEvent, place: Place): (() => void) | undefined {
    const pid = selected();
    const step = ARROW_STEPS[e.key];
    const hasCommand = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && (e.shiftKey || (place.isBlock && hasCommand))) return () => { if (pid) void runs.run(pid); };
    if (e.code === "KeyB" && e.ctrlKey && e.altKey) return addBelow;
    if (e.key.toLowerCase() === "m" && e.shiftKey && e.metaKey) return () => { if (pid) void structure.joinWithNext(pid); };
    if (step && e.altKey && e.metaKey) return () => moveCell(step);
    if (step && e.altKey) return () => places.moveSelection(step, place.isEditor ? "editor" : place.isBlock ? "block" : "none");
    if (!place.isBlock || e.altKey || hasCommand) return undefined;
    if (step) return () => places.moveSelection(step, "block");
    return e.key === "Enter" && pid ? () => openCell(pid, place) : undefined;
  }

  return (e: KeyboardEvent) => {
    // An editor that handled the key marks the event.
    if (e.defaultPrevented || isComposingKey(e)) return;
    const target = e.target as HTMLElement;
    const isOutsideCells = target.closest(".note-nav, .note-forms") !== null;
    const action = navigatorAction(e) ?? (isOutsideCells ? undefined : cellAction(e, placeOf(target)));
    if (!action) return;
    e.preventDefault();
    action();
  };
}
