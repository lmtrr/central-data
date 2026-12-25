import { createEffect } from "solid-js";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import type { ExecutorSummary } from "../../spark/types";

export interface PaneProps {
  conn: () => Connection;
  app: SparkApplication;
  onCounts?: (update: Record<string, TabCount | undefined>) => void;
  onStageClick?: (stageId: number, attemptId?: number) => void;
  onJobClick?: (jobId: number) => void;
  onLogOpen?: (executorId: string) => void;
  jumpTo?: () => number | null;
  /** No value selects the first attempt in the list. */
  jumpAttempt?: () => number | undefined;
  onJumped?: () => void;
}

export const hasLog = (executor: ExecutorSummary) => Object.keys(executor.executorLogs ?? {}).length > 0;

export interface TabCount {
  total: number;
  running: number;
}

// A job or a query that runs is RUNNING, and a stage is ACTIVE.
const RUNNING_STATUSES = new Set(["RUNNING", "ACTIVE"]);

export const runningCount = (items: { status?: string }[] | null) =>
  items?.filter((item) => RUNNING_STATUSES.has(item.status ?? "")).length ?? 0;

export function reportCount(props: PaneProps, name: string, n: () => number | undefined, running: () => number = () => 0): void {
  createEffect(() => {
    const total = n();
    props.onCounts?.({ [name]: total === undefined ? undefined : { total, running: running() } });
  });
}
