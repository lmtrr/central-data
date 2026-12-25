import { createSignal } from "solid-js";
import { reportInfo } from "../../status";

/** Keeps the cell that a queue sent, so the next session can tell about a queue that did not end. */
export function createQueueMemory(tabKey: string) {
  const storageKey = `zeppelin.queue:${tabKey}`;
  const [interrupted, setInterrupted] = createSignal<string>();
  try { setInterrupted(localStorage.getItem(storageKey) ?? undefined); }
  catch { /* Draft storage reports unavailable local storage. */ }

  /** Without an id, no cell waits for an answer. */
  function checkpoint(id?: string) {
    try {
      if (id) localStorage.setItem(storageKey, id);
      else localStorage.removeItem(storageKey);
    } catch { reportInfo("Could not save the queue status on this device."); }
    setInterrupted(undefined);
  }

  return {
    /** The last cell that a queue of an earlier session sent without an answer. */
    interrupted,
    checkpoint,
  };
}
