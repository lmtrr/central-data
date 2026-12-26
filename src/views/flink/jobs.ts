import type { Col } from "../../components/DataTable";

export const JOB_STATES = ["All", "Active", "Finished", "Canceled", "Failed"] as const;
export type JobStateFilter = (typeof JOB_STATES)[number];
const ENDED_STATES = new Set(["FINISHED", "FAILED", "CANCELED"]);

export interface FlinkJob {
  id: string; name: string | null; state: string | null; startTime: number | null; endTime: number | null;
  duration: number | null; runningTasks: number; totalTasks: number;
}

export const isActive = (job: FlinkJob) => !ENDED_STATES.has(job.state ?? "");

export function inState(job: FlinkJob, filter: JobStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return isActive(job);
  return job.state === filter.toUpperCase();
}

export const JOB_COLUMNS: Col<FlinkJob>[] = [
  { id: "name", header: "Name", accessor: (j) => j.name, width: 260, flexible: true },
  { id: "state", header: "State", kind: "status", accessor: (j) => j.state, width: 120 },
  { id: "tasks", header: "Running tasks", kind: "progress", accessor: (j) => (isActive(j) ? j.runningTasks : null), progressTotal: (j) => j.totalTasks, width: 130 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (j) => j.startTime, width: 155 },
  { id: "endTime", header: "End time", kind: "date", accessor: (j) => j.endTime, width: 155 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (j) => j.duration, width: 100 },
  { id: "id", header: "ID", accessor: (j) => j.id, width: 260 },
];

export const jobPage = (url: string, job: FlinkJob) =>
  `${url}/#/job/${isActive(job) ? "running" : "completed"}/${job.id}/overview`;
