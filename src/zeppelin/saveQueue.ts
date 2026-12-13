/**
 * Runs `save` one call at a time. Requests that arrive during a save are merged into one more save,
 * so the server gets the changes in order and the last state always goes out.
 */
export function createSaveQueue(save: () => Promise<void>): () => Promise<void> {
  let requested = false;
  let running: Promise<void> | null = null;

  async function drain() {
    try {
      while (requested) {
        requested = false;
        await save();
      }
    } finally {
      // Clear the queue before another promise callback can enqueue an edit.
      running = null;
    }
  }

  return () => {
    requested = true;
    if (running) return running;
    let start!: () => void;
    const promise = new Promise<void>((resolve, reject) => {
      start = () => { void drain().then(resolve, reject); };
    });
    running = promise;
    start();
    return promise;
  };
}
