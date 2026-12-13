import { onCleanup } from "solid-js";
import { reportError } from "../status";

const listeners = new Set<(connection: string) => void>();

export function watchIndex(listener: (connection: string) => void) {
  listeners.add(listener);
  onCleanup(() => listeners.delete(listener));
}

export function invalidateIndex(connection: string) {
  for (const listener of listeners) {
    try { listener(connection); }
    catch (error) { reportError(`Could not refresh the notebook index: ${error}`); }
  }
}
