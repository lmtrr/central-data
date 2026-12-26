export interface JobData {
  id: number;
  jobGroup?: string | null;
  name: string;
  description?: string;
  submissionTime?: number | null;
  completionTime?: number | null;
  stageIds: number[];
  status: string;
  numTasks: number;
  numCompletedTasks: number;
  numSkippedTasks?: number;
  totalTasks: number;
  [k: string]: unknown;
}

/** Spark also counts the tasks that it skipped, because it had their result already. */
export const tasksToRun = (job: JobData) => job.numTasks - (job.numSkippedTasks ?? 0);

export interface StageData {
  id: number;
  attemptId: number;
  name: string;
  description?: string;
  status: string;
  numTasks: number;
  numCompleteTasks: number;
  numFailedTasks?: number;
  diskBytesSpilled?: number;
  jvmGcTime?: number;
  shuffleFetchWaitTime?: number;
  shuffleWriteTime?: number;
  failureReason?: string;
  submissionTime?: number | null;
  firstTaskLaunchedTime?: number | null;
  completionTime?: number | null;
  executorRunTime: number;
  executorCpuTime: number;
  inputBytes: number;
  outputBytes: number;
  shuffleReadBytes: number;
  shuffleWriteBytes: number;
  [k: string]: unknown;
}

export interface TaskData {
  taskMetrics?: {
    inputMetrics?: { bytesRead: number };
    shuffleReadMetrics?: { localBytesRead: number; remoteBytesRead: number };
  };
  id: number;
  index: number;
  attempt: number;
  launchTime?: number | null;
  executorId: string;
  host: string;
  locality?: string;
  speculative: boolean;
  duration: number;
  status: string;
  errorMessage?: string;
  [k: string]: unknown;
}

export interface ExecutorSummary {
  id: string;
  address: string;
  active: boolean;
  totalCores: number;
  activeTasks: number;
  failedTasks: number;
  completedTasks: number;
  totalTasks: number;
  memoryUsed: number;
  maxMemory: number;
  diskUsed: number;
  executorLogs?: Record<string, string>;
  totalGCTime?: number;
  totalDuration?: number;
  totalInputBytes?: number;
  totalShuffleRead?: number;
  totalShuffleWrite?: number;
  removeReason?: string;
  [k: string]: unknown;
}

export interface EnvironmentInfo {
  runtime: { javaVersion: string; javaHome: string; scalaVersion: string };
  sparkProperties: [string, string][];
  hadoopProperties: [string, string][];
  systemProperties: [string, string][];
  metricsProperties: [string, string][];
  classpathEntries: [string, string][];
}

export interface RddStorageInfo {
  id: number;
  name: string;
  numPartitions: number;
  numCachedPartitions: number;
  storageLevel: string;
  memoryUsed: number;
  diskUsed: number;
}

export interface SqlExecutionInfo {
  id: number;
  status: string;
  description: string;
  submissionTime?: number | null;
  duration: number;
  runningJobIds: number[];
  successJobIds: number[];
  failedJobIds: number[];
}

export interface SqlMetric { name: string; value: string }

export interface SqlExecutionDetail {
  planDescription?: string;
  errorMessage?: string;
  nodes: { nodeId: number; nodeName: string; metrics: SqlMetric[] }[];
}

/** Each list has the minimum, the quartiles and the maximum. */
export interface TaskSummary {
  duration?: number[];
  jvmGcTime?: number[];
  schedulerDelay?: number[];
  memoryBytesSpilled?: number[];
  diskBytesSpilled?: number[];
  peakExecutionMemory?: number[];
  inputMetrics?: { bytesRead: number[] };
  outputMetrics?: { bytesWritten: number[] };
  shuffleReadMetrics?: { readBytes: number[] };
  shuffleWriteMetrics?: { writeBytes: number[] };
}
