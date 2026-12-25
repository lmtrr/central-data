import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { reportInfo } from "../../status";
import { nextRunStart, readRunHistory, recordRuns, type RunRecord, type RunStart } from "../../zeppelin/execution";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const RUN_TICK_MS = 1000;

interface Options {
  tabKey: string;
  cells: Accessor<ZeppelinParagraph[]>;
  loaded: Accessor<boolean>;
  /** A note from the cache can have an old state, so a difference from it does not show when a run started. */
  readFromServer: Accessor<boolean>;
  isVisible: () => boolean;
}

/** The finished runs of the cells, and the time since the start of the runs that the app saw start. */
export function createRunTimes({ tabKey, cells, loaded, readFromServer, isVisible }: Options) {
  const storageKey = `zeppelin.runTimes:${tabKey}`;
  const timedCells = createMemo(cells, [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p === b[i] || (p.id === b[i].id &&
      p.status === b[i].status && p.dateStarted === b[i].dateStarted && p.dateFinished === b[i].dateFinished)),
  });
  let restored: RunRecord[] | undefined;
  try { restored = readRunHistory(storageKey); }
  catch { reportInfo("Could not restore local run times."); }
  const [keep, setKeep] = createSignal(restored !== undefined);
  const runs = createMemo<RunRecord[]>(previous => loaded() ? recordRuns(previous, timedCells()) : previous, restored ?? []);
  createEffect(() => {
    if (!keep() || !loaded()) return;
    try { localStorage.setItem(storageKey, JSON.stringify(runs())); }
    catch { setKeep(false); reportInfo("Could not save local run times."); }
  });

  const [now, setNow] = createSignal(Date.now());
  const starts = createMemo<ReadonlyMap<string, RunStart>>(last => {
    const known = readFromServer() ? timedCells() : [];
    return new Map(known.map(p => [p.id, nextRunStart(last.get(p.id), p.status)]));
  }, new Map());
  const countsTime = createMemo(() => isVisible() && [...starts().values()].some(start => typeof start === "number"));
  createEffect(() => {
    if (!countsTime()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), RUN_TICK_MS);
    onCleanup(() => clearInterval(timer));
  });

  return {
    runs,
    keep,
    toggleKeep(enabled: boolean) {
      if (!enabled) {
        try { localStorage.removeItem(storageKey); }
        catch { return reportInfo("Could not remove local run times."); }
      }
      setKeep(enabled);
    },
    elapsed(pid: string): number | null {
      const start = starts().get(pid);
      return typeof start === "number" ? Math.max(0, now() - start) : null;
    },
  };
}
