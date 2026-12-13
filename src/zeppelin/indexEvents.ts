import { onCleanup } from "solid-js";

const listeners = new Set<(connection: string) => void>();

export function watchIndex(listener: (connection: string) => void) {
  listeners.add(listener);
  onCleanup(() => listeners.delete(listener));
}

export function invalidateIndex(connection: string) {
  for (const listener of listeners) listener(connection);
}
