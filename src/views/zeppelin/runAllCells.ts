import { createEffect, createSignal } from "solid-js";
import { isExecuting, isTerminal } from "../../zeppelin/runState";
import type { ZeppelinParagraph } from "../../zeppelin/types";

/** The cells of Run all that did not finish yet, as they were before the run. */
export function createRunAllCells(cells: () => ZeppelinParagraph[]) {
  const [runAllCells, setRunAllCells] = createSignal<ReadonlyMap<string, ZeppelinParagraph>>(new Map());

  createEffect<ReadonlySet<string>>(active => {
    const waiting = runAllCells();
    if (!waiting.size) return new Set();
    const next = new Set(active);
    const finished = cells().filter(p => {
      const before = waiting.get(p.id);
      if (!before) return false;
      if (isExecuting(p.status)) next.add(p.id);
      return isTerminal(p.status) &&
        (next.has(p.id) || p.dateStarted !== before.dateStarted || p.dateFinished !== before.dateFinished);
    });
    if (finished.length) setRunAllCells(new Map([...waiting].filter(([id]) => !finished.some(p => p.id === id))));
    return next;
  }, new Set<string>());

  return [runAllCells, setRunAllCells] as const;
}
