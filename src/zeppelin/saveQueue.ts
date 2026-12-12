/**
 * Runs `save` one call at a time. Requests that arrive during a save are merged into one more save,
 * so the server gets the changes in order and the last state always goes out.
 */
export function createSaveQueue(save: () => Promise<void>): () => Promise<void> {
  let requested = false;
  let running: Promise<void> | null = null;

  async function drain() {
    while (requested) {
      requested = false;
      await save();
    }
  }

  return () => {
    requested = true;
    running ??= drain().finally(() => { running = null; });
    return running;
  };
}
