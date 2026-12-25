import { createMemo, createSignal } from "solid-js";
import { reportInfo } from "../../status";
import type { CellCopy } from "./cellStructure";
import type { Notebook } from "./notebook";

/** The cells that the user marked, the saved selection, and the copied cells. */
export function createCellSelection({ tabKey, cells, cell }: Notebook) {
  const storageKey = `zeppelin.selection:${tabKey}`;
  const [marked, setMarked] = createSignal<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = createSignal<string[]>([]);
  const [copies, setCopies] = createSignal<CellCopy[]>([]);
  const markedCells = createMemo(() => marked().size ? cells().filter(p => marked().has(p.id)) : []);

  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(stored) && stored.every(id => typeof id === "string")) setSaved(stored);
  } catch { reportInfo("Could not restore the saved cell selection."); }

  function mark(pid: string, isMarked: boolean) {
    const next = new Set(marked());
    if (isMarked) next.add(pid);
    else next.delete(pid);
    setMarked(next);
  }

  function save(pids: string[]) {
    try {
      if (pids.length) localStorage.setItem(storageKey, JSON.stringify(pids));
      else localStorage.removeItem(storageKey);
      setSaved(pids);
    } catch { reportInfo("Could not save the cell selection."); }
  }

  function restore() {
    if (!saved().every(id => cell(id))) return reportInfo("A saved cell is missing. Choose a new selection.");
    setMarked(new Set(saved()));
  }

  return { marked, markedCells, mark, clear: () => setMarked(new Set<string>()), saved, save, restore, copies, setCopies };
}
