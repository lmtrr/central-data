import type { Connection } from "../connections/types";
import { delay } from "./flink/savepoint";
import { serverAddress } from "./serverSignal";
import { autoRefreshConnection } from "./spark/query";

const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

interface StopFollow {
  conn: () => Connection;
  /** The connection that got the stop request. */
  stoppedOn: Connection;
  /** False when the item ended or is not in the list. */
  isActive: () => boolean;
  signal: AbortSignal;
}

/** Refreshes the lists after an accepted stop, because a server needs some seconds to end a job. */
export async function followStop({ conn, stoppedOn, isActive, signal }: StopFollow): Promise<void> {
  const address = serverAddress(stoppedOn);
  for (const wait of WAITS_MS) {
    await delay(wait);
    if (signal.aborted || serverAddress(conn()) !== address) return;
    const hasEnded = !isActive();
    // The totals of a cluster can change a moment after the end of the item.
    autoRefreshConnection(stoppedOn.id);
    if (hasEnded) return;
  }
}
