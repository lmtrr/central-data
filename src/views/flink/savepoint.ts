const POLL_INTERVAL_MS = 2000;
const POLL_LIMIT_MS = 10 * 60 * 1000;
const MAX_FAILED_POLLS = 3;

export interface SavepointStatus { completed: boolean; location: string | null; failure: string | null }

export const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Reads the status until the savepoint completes. Gives null when the signal stops the polling. */
export async function waitForSavepoint(
  readStatus: () => Promise<SavepointStatus>, signal: AbortSignal,
): Promise<SavepointStatus | null> {
  const deadline = Date.now() + POLL_LIMIT_MS;
  let failedPolls = 0;
  while (Date.now() < deadline) {
    await delay(POLL_INTERVAL_MS);
    if (signal.aborted) return null;
    try {
      const status = await readStatus();
      if (signal.aborted) return null;
      if (status.completed) return status;
      failedPolls = 0;
    } catch (e) {
      failedPolls += 1;
      if (failedPolls >= MAX_FAILED_POLLS) {
        throw new Error(`The app cannot read the status of the savepoint. Flink can continue it. ${String(e)}`);
      }
    }
  }
  throw new Error("The savepoint is not complete after 10 minutes. The app stops the status check, but Flink continues the savepoint.");
}
