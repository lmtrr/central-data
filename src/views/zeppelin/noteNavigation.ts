import { createSignal } from "solid-js";
import { reportInfo } from "../../status";
import { isCollapsed } from "../../zeppelin/cellConfig";
import type { createCellEdits } from "./cellEdits";
import { cellLocations } from "./cellLocations";
import type { createCellPlaces } from "./cellPlaces";
import type { createCellVisibility } from "./cellVisibility";
import type { Notebook } from "./notebook";
import type { Hit, Mode } from "./NotebookNavigator";

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  places: ReturnType<typeof createCellPlaces>;
  visibility: ReturnType<typeof createCellVisibility>;
}

/** The search in the note, and the way to a cell or to a place in its code. */
export function createNoteNavigation(notebook: Notebook, { edits, places, visibility }: Options) {
  const { cell } = notebook;
  const { selected, handles, focusBlock } = places;
  const [navigator, setNavigator] = createSignal<Mode>();
  const [symbol, setSymbol] = createSignal("");
  const [findRequests, setFindRequests] = createSignal(0);
  function openNavigator(mode: Mode, name = "") {
    setSymbol(name);
    setNavigator(mode);
    setFindRequests(count => count + 1);
  }

  const locations = cellLocations({
    selected, editor: id => handles.get(id), exists: id => !!cell(id), show: id => reveal(id, false),
  });

  function reveal(id: string, record = true) {
    const p = cell(id);
    if (!p) return;
    if (record) locations.remember();
    if (isCollapsed(p.config ?? undefined)) visibility.setCollapsed(p, false);
    visibility.showCode(id);
    places.select(id);
  }

  /** The result is false if the cell does not have the text of the hit now. */
  async function openHit(hit: Hit, replacement?: string, record?: boolean): Promise<boolean> {
    reveal(hit.id, record);
    const isDone = await handles.get(hit.id)?.select(hit.from, hit.to, hit.text, replacement) === true;
    if (!isDone) reportInfo("The cell changed. Search again.");
    return isDone;
  }

  async function navigate(hit: Hit, replacement?: string, record?: boolean): Promise<boolean> {
    if (replacement !== undefined && edits.drafts.reviews().has(hit.id)) {
      reportInfo("Resolve the draft before replacing text.");
      return false;
    }
    const isDone = await openHit(hit, replacement, record);
    if (isDone && replacement === undefined) setNavigator(undefined);
    return isDone;
  }

  function closeNavigator() {
    setNavigator(undefined);
    const pid = selected();
    if (pid) focusBlock(pid);
  }

  return {
    mode: navigator, symbol, findRequests, locations, reveal, openHit, navigate,
    open: openNavigator,
    close: closeNavigator,
    toggleFind: () => (navigator() ? setNavigator(undefined) : openNavigator("Find")),
  };
}

export type NoteNavigation = ReturnType<typeof createNoteNavigation>;
