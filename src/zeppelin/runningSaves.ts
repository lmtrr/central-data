const running = new Map<string, Set<Promise<void>>>();

export function trackSave(connectionId: string, save: Promise<void>): Promise<void> {
  const saves = running.get(connectionId) ?? new Set();
  running.set(connectionId, saves.add(save));
  const end = () => {
    saves.delete(save);
    if (saves.size === 0 && running.get(connectionId) === saves) running.delete(connectionId);
  };
  void save.then(end, end);
  return save;
}

/** Waits for the saves of the notes of a connection. */
export async function savesEnded(connectionId: string): Promise<void> {
  while (running.has(connectionId)) await Promise.allSettled(running.get(connectionId)!);
}
