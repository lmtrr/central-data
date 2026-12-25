import { formatBytes, formatDuration } from "../format";
import { errorSummary } from "../views/spark/failure";
import type { ExecutorSummary, StageData } from "./types";

export interface Insight {
  level: "error" | "warn";
  title: string;
  advice: string;
  stageId?: number;
  attemptId?: number;
  executorId?: string;
}

const MB = 1024 * 1024;
const MIN_SPILL_BYTES = 100 * MB;
const MAX_SHUFFLE_BYTES_PER_TASK = 512 * MB;
const MAX_GC_SHARE = 0.1;
// The numbers of a short stage say little.
const MIN_RUN_TIME_MS = 30_000;
const MANY_TASKS = 1000;
const SMALL_TASK_MS = 100;
// Spark also gives a reason when it removes an executor that has no work.
const LOST_EXECUTOR = /exited|lost|memory|heartbeat|failed|preempted/i;

function stageInsights(stage: StageData, stages: StageData[]): Insight[] {
  const found: Insight[] = [];
  const add = (level: Insight["level"], title: string, advice: string) => found.push({ level, title, advice, stageId: stage.id, attemptId: stage.attemptId });
  const failedTasks = stage.numFailedTasks ?? 0;
  const spill = stage.diskBytesSpilled ?? 0;
  const gcShare = stage.executorRunTime >= MIN_RUN_TIME_MS ? (stage.jvmGcTime ?? 0) / stage.executorRunTime : 0;
  const shufflePerTask = stage.numTasks > 0 ? stage.shuffleReadBytes / stage.numTasks : 0;
  const timePerTask = stage.numCompleteTasks > 0 ? stage.executorRunTime / stage.numCompleteTasks : Infinity;

  if (stage.status === "FAILED") {
    const reason = stage.failureReason ? errorSummary(stage.failureReason) : "Spark gives no reason.";
    const hasCompleted = stages.some((s) => s.id === stage.id && s.attemptId > stage.attemptId && s.status === "COMPLETE");
    if (hasCompleted) add("warn", "An attempt of the stage failed, and a later one completed", reason);
    else add("error", "The stage failed", reason);
  } else if (failedTasks > 0) {
    add("warn", `${failedTasks} failed ${failedTasks === 1 ? "task" : "tasks"}`,
      "Spark ran them again. Look at the errors in the Tasks tab of the stage.");
  }
  if (spill >= MIN_SPILL_BYTES) {
    add("warn", `${formatBytes(spill)} of spill to disk`,
      "The data of a task does not fit in its memory. Use more partitions or more executor memory.");
  }
  if (shufflePerTask > MAX_SHUFFLE_BYTES_PER_TASK) {
    add("warn", `${formatBytes(shufflePerTask)} of shuffle data for each task`,
      "Use more shuffle partitions (spark.sql.shuffle.partitions).");
  }
  if (gcShare > MAX_GC_SHARE) {
    add("warn", `${Math.round(gcShare * 100)}% of the task time is garbage collection`,
      "Use more executor memory, fewer cores for each executor, or less cached data.");
  }
  if (stage.numCompleteTasks >= MANY_TASKS && timePerTask < SMALL_TASK_MS) {
    add("warn", `${stage.numCompleteTasks.toLocaleString()} tasks with an average of ${formatDuration(Math.round(timePerTask))}`,
      "The start of a task can take longer than its work. Use fewer partitions or larger input files.");
  }
  return found;
}

function lostExecutors(executors: ExecutorSummary[]): Insight[] {
  const lost = executors.filter((e) => !e.active && LOST_EXECUTOR.test(e.removeReason ?? ""));
  if (lost.length === 0) return [];
  return [{
    level: "error",
    title: lost.length === 1 ? `Executor ${lost[0].id} was lost` : `${lost.length} executors were lost`,
    advice: errorSummary(lost[0].removeReason!),
    executorId: lost[0].id,
  }];
}

/** Finds common problems of an application. The errors come first. */
export function findInsights(stages: StageData[], executors: ExecutorSummary[]): Insight[] {
  const all = [...lostExecutors(executors), ...stages.flatMap((stage) => stageInsights(stage, stages))];
  return [...all.filter((i) => i.level === "error"), ...all.filter((i) => i.level === "warn")];
}
