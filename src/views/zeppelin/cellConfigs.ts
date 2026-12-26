import { batch, createMemo, createSignal } from "solid-js";
import { reportError } from "../../status";
import { columnWidth } from "../../zeppelin/cellConfig";
import { trackSave } from "../../zeppelin/runningSaves";
import type { ZeppelinParagraph, ZeppelinParagraphConfig } from "../../zeppelin/types";
import type { Notebook } from "./notebook";

type ApplyConfig = (config: ZeppelinParagraphConfig) => ZeppelinParagraphConfig;

interface ConfigChange {
  pid: string;
  apply: ApplyConfig;
  /** The view of the user stays also when the user cannot change the note, so a failure needs no message. */
  isOptional: boolean;
}

/** The changes of cell settings show at once. A server copy that arrives before their save ends must not hide them. */
export function createCellConfigs({ connectionId, noteId, api, note, cell: cellById, patchCell, dropOlderReads, handleError }: Notebook) {
  const [changes, setChanges] = createSignal<ConfigChange[]>([]);
  const saves = new Map<string, Promise<void>>();
  const changesByCell = createMemo(() => {
    const byCell = new Map<string, ConfigChange[]>();
    for (const change of changes()) byCell.set(change.pid, [...(byCell.get(change.pid) ?? []), change]);
    return byCell;
  });
  // A new object makes the view of a cell update, so a cell with the same changes keeps its object.
  const changedCells = new WeakMap<ZeppelinParagraph, { changes: ConfigChange[]; cell: ZeppelinParagraph }>();

  function withChanges(p: ZeppelinParagraph): ZeppelinParagraph {
    const own = changesByCell().get(p.id);
    if (!own) return p;
    const last = changedCells.get(p);
    if (last?.changes.length === own.length && own.every((change, i) => change === last.changes[i])) return last.cell;
    const cell = { ...p, config: own.reduce((config, change) => change.apply(config), p.config ?? {}) };
    changedCells.set(p, { changes: own, cell });
    return cell;
  }

  function queueSave(change: ConfigChange) {
    // Each request has the full config, so the requests of one cell must arrive in order.
    const previous = saves.get(change.pid);
    const save = previous ? previous.then(() => saveChange(change)) : saveChange(change);
    saves.set(change.pid, trackSave(connectionId, save));
  }

  async function saveChange(change: ConfigChange) {
    const { pid, apply, isOptional } = change;
    // The newest config without the later changes. Each of them has its own request.
    const changed = () => {
      const cell = note()?.paragraphs.find(p => p.id === pid);
      return cell && apply(cell.config ?? {});
    };
    let isSaved = false;
    try {
      const config = changed();
      if (!config) return;
      await api("zeppelin.paragraph.config", { noteId, paragraphId: pid, config });
      isSaved = true;
      // A read that started before the end of the save can have the old config.
      dropOlderReads();
    } catch (e) {
      if (!handleError(pid, e) && !isOptional) reportError(e);
    } finally {
      batch(() => {
        if (isSaved) patchCell({ id: pid, config: changed() });
        setChanges(all => all.filter(item => item !== change));
      });
    }
  }

  function change(pids: string[], apply: ApplyConfig, isOptional = false) {
    const added = pids.map(pid => ({ pid, apply, isOptional }));
    setChanges(all => [...all, ...added]);
    added.forEach(queueSave);
  }

  return {
    /** The cells of the note with the changes that are not saved yet. */
    cells: createMemo(() => {
      const cells = note()?.paragraphs ?? [];
      return changesByCell().size ? cells.map(withChanges) : cells;
    }),
    change,
    setColumns(pid: string, columns: number) {
      if (columnWidth(cellById(pid)?.config) !== columns) change([pid], config => ({ ...config, colWidth: columns }));
    },
    /** Ends when the changes of the cell, or of all cells, have an answer. */
    settled: (pid?: string): Promise<unknown> => (pid === undefined ? Promise.all(saves.values()) : saves.get(pid) ?? Promise.resolve()),
  };
}
