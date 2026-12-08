const listeners = new Map<string, Set<() => void>>();

export function onRefreshRequest(key: string, cb: () => void): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(cb);
  return () => set!.delete(cb);
}

export function requestRefresh(key: string): void {
  listeners.get(key)?.forEach((cb) => cb());
}
