import { getCurrentWindow } from "@tauri-apps/api/window";
import { sendNotification } from "@tauri-apps/plugin-notification";
import type { Connection } from "../../connections/types";
import { formatDuration } from "../../format";
import { shouldNotify } from "../../notify";

const NOTIFY_AFTER_SEC = 60;
const TITLES: Record<string, string> = { FINISHED: "Run finished", ERROR: "Run failed", ABORT: "Run stopped" };

export interface EndedRun {
  title: string;
  status: string;
  started: number;
}

/** Tells the end of a long run when the user does not look at the notebook. */
export async function notifyRun(conn: Connection, isVisible: () => boolean, run: EndedRun): Promise<void> {
  const durationMs = Date.now() - run.started;
  const settings = {
    enabled: conn.zeppelinNotify !== false,
    thresholdSec: conn.zeppelinNotifySec ?? NOTIFY_AFTER_SEC,
  };
  let focused = true;
  try {
    focused = await getCurrentWindow().isFocused();
  } catch { /* not in tauri */ }
  if (!shouldNotify(durationMs, settings, focused, isVisible())) return;
  try {
    sendNotification({
      title: `${TITLES[run.status] ?? "Run ended"}: ${run.title}`,
      body: `Duration: ${formatDuration(durationMs)}`,
    });
  } catch { /* notifications unavailable */ }
}
