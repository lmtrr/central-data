import { exportInParts } from "./exportFile";
import { formatBytes } from "./format";
import type { LogChunk } from "./spark/logstate";
import { endTask, reportError, reportSuccess, startTask, updateTask } from "./status";
import { reportStopped, transferState, TransferStopped } from "./transfer";

const PART_BYTES = 4 * 1024 * 1024;
// YARN sends all bytes from the start of a part to the end of the log, so a very large log needs much memory.
const MAX_SAVED_BYTES = 200 * 1024 * 1024;
const PROBE_BYTES = 1024;
// The sidecar holds back the last bytes of a log if they are not a complete UTF-8 character.
const MAX_CHARACTER_BYTES = 4;

export interface LogRange { byteLength: number; offset?: number }

export function logFileName(...parts: (string | null | undefined)[]): string {
  const name = parts.filter(Boolean).join("-").replace(/[/:]/g, "_");
  return /\.\w+$/.test(name) ? name : `${name}.log`;
}

/** Asks for a file, and writes the complete log to it. The log can grow, so the save ends at the end that it had at the start. */
export async function saveLog(name: string, read: (range: LogRange) => Promise<LogChunk>): Promise<void> {
  const label = `Saving "${name}"…`;
  let stopped = false;
  let task: number | undefined;
  try {
    let saved = 0;
    let total = 0;
    const done = await exportInParts("start_log", { name }, async (append) => {
      task = startTask(label, undefined, () => { stopped = true; });
      ({ total } = await read({ byteLength: PROBE_BYTES }));
      const start = Math.max(total - MAX_SAVED_BYTES, 0);
      for (let offset = start; offset < total;) {
        const part = await read({ byteLength: Math.min(PART_BYTES, total - offset), offset });
        if (stopped) return false;
        if (part.end <= offset) {
          if (total - offset < MAX_CHARACTER_BYTES) break;
          throw new Error("The server did not give the complete log. Try again.");
        }
        await append(part.text);
        offset = part.end;
        saved = offset - start;
        updateTask(task, transferState(label, { done: saved, total: total - start }));
      }
      return true;
    });
    if (stopped) reportStopped(`save of "${name}"`, new TransferStopped());
    else if (done) reportSuccess(total > MAX_SAVED_BYTES ? `Saved the last ${formatBytes(saved)} of the log` : `Saved ${formatBytes(saved)} of the log`);
  } catch (e) {
    reportError(e);
  } finally {
    if (task !== undefined) endTask(task);
  }
}
