import { batch, createMemo, createSignal, type Accessor } from "solid-js";
import { reportError } from "../../status";
import { trackSave } from "../../zeppelin/runningSaves";
import type { ZeppelinNote, ZeppelinParagraph, ZeppelinParagraphConfig } from "../../zeppelin/types";

type ApplyConfig = (config: ZeppelinParagraphConfig) => ZeppelinParagraphConfig;

interface ConfigChange {
  pid: string;
  apply: ApplyConfig;
  /** The view of the user stays also when the user cannot change the note, so a failure needs no message. */
  isOptional: boolean;
}

interface Options {
  connectionId: string;
  note: Accessor<ZeppelinNote | null>;
  send: (pid: string, config: ZeppelinParagraphConfig) => Promise<unknown>;
  /** Puts the saved config into the note. */
  saved: (pid: string, config: ZeppelinParagraphConfig | undefined) => void;
  /** Makes the answers to the reads from before a change old. */
  dropOlderReads: () => void;
  /** Gives true when the error needs no message, for example after another client removed the cell. */
  handleError: (pid: string, error: unknown) => boolean;
}

/** The changes of cell settings show at once. A server copy that arrives before their save ends must not hide them. */
export function createCellConfigs({ connectionId, note, send, saved, dropOlderReads, handleError }: Options) {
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
      await send(pid, config);
      isSaved = true;
      // A read that started before the end of the save can have the old config.
      dropOlderReads();
    } catch (e) {
      if (!handleError(pid, e) && !isOptional) reportError(e);
    } finally {
      batch(() => {
        if (isSaved) saved(pid, changed());
        setChanges(all => all.filter(item => item !== change));
      });
    }
  }

  return {
    /** The cells of the note with the changes that are not saved yet. */
    cells: createMemo(() => {
      const cells = note()?.paragraphs ?? [];
      return changesByCell().size ? cells.map(withChanges) : cells;
    }),
    change(pids: string[], apply: ApplyConfig, isOptional = false) {
      const added = pids.map(pid => ({ pid, apply, isOptional }));
      setChanges(all => [...all, ...added]);
      added.forEach(queueSave);
    },
    /** Ends when the changes of the cell, or of all cells, have an answer. */
    settled: (pid?: string): Promise<unknown> => (pid === undefined ? Promise.all(saves.values()) : saves.get(pid) ?? Promise.resolve()),
  };
}
