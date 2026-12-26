import { type Col, usageColumn } from "../../components/DataTable";
import { formatBytes } from "../../format";

const BYTES_PER_MB = 1024 * 1024;
export const APP_STATES = ["All", "Active", "Finished", "Failed"] as const;
export type AppStateFilter = (typeof APP_STATES)[number];

export interface MasterApplication {
  id: string;
  active: boolean;
  name: string | null;
  user: string | null;
  state: string | null;
  cores: number | null;
  memoryPerExecutorMB: number | null;
  startTime: number | null;
  duration: number | null;
}

export interface MasterDriver {
  id: string;
  active: boolean;
  mainClass: string | null;
  state: string | null;
  cores: number | null;
  memoryMB: number | null;
  worker: string | null;
  startTime: number | null;
}

interface MasterWorker {
  id: string;
  host: string | null;
  port: number | null;
  webUiAddress: string | null;
  state: string | null;
  cores: number | null;
  coresUsed: number | null;
  memoryMB: number | null;
  memoryUsedMB: number | null;
  lastHeartbeat: number | null;
}

export interface MasterState {
  status: string | null;
  aliveWorkers: number | null;
  cores: number | null;
  coresUsed: number | null;
  memoryMB: number | null;
  memoryUsedMB: number | null;
  workers: MasterWorker[];
  applications: MasterApplication[];
  drivers: MasterDriver[];
}

const megabytes = (mb: number | null) => (mb == null ? null : mb * BYTES_PER_MB);
export const memoryUsage = (o: { memoryMB: number | null; memoryUsedMB: number | null }) =>
  ({ used: megabytes(o.memoryUsedMB), total: megabytes(o.memoryMB) });

export function inState(app: MasterApplication, filter: AppStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return app.active;
  const failed = app.state === "FAILED" || app.state === "KILLED";
  return !app.active && failed === (filter === "Failed");
}

export const APP_COLUMNS: Col<MasterApplication>[] = [
  { id: "id", header: "ID", accessor: (a) => a.id, width: 210 },
  { id: "name", header: "Name", accessor: (a) => a.name, width: 155, flexible: true },
  { id: "user", header: "User", accessor: (a) => a.user, width: 80 },
  { id: "state", header: "State", kind: "status", accessor: (a) => a.state, width: 120 },
  { id: "cores", header: "Cores", kind: "number", accessor: (a) => a.cores, width: 65 },
  { id: "memory", header: "Memory per executor", kind: "bytes", accessor: (a) => megabytes(a.memoryPerExecutorMB), width: 140 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (a) => a.startTime, width: 155 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (a) => a.duration, width: 110 },
];

export const DRIVER_COLUMNS: Col<MasterDriver>[] = [
  { id: "id", header: "ID", accessor: (d) => d.id, width: 250 },
  { id: "mainClass", header: "Main class", accessor: (d) => d.mainClass, width: 280 },
  { id: "state", header: "State", kind: "status", accessor: (d) => d.state, width: 120 },
  { id: "cores", header: "Cores", kind: "number", accessor: (d) => d.cores, width: 80 },
  { id: "memory", header: "Memory", kind: "bytes", accessor: (d) => megabytes(d.memoryMB), width: 110 },
  { id: "worker", header: "Worker", accessor: (d) => d.worker, width: 320 },
  { id: "submitted", header: "Submitted", kind: "date", accessor: (d) => d.startTime, width: 170 },
];

export const WORKER_COLUMNS: Col<MasterWorker>[] = [
  { id: "id", header: "ID", accessor: (w) => w.id, width: 320 },
  { id: "host", header: "Host", accessor: (w) => [w.host, w.port].filter((part) => part != null).join(":"), width: 180 },
  { id: "state", header: "State", kind: "status", accessor: (w) => w.state, width: 140 },
  // An application takes all cores by default, so a full worker is normal.
  { ...usageColumn<MasterWorker>("cores", "Cores used", 140, (w) => ({ used: w.coresUsed, total: w.cores })), neutral: true },
  { ...usageColumn<MasterWorker>("memory", "Memory used", 210, memoryUsage, formatBytes), neutral: true },
  { id: "heartbeat", header: "Last heartbeat", kind: "date", accessor: (w) => w.lastHeartbeat, width: 170 },
  { id: "webUi", header: "Web UI", kind: "link", accessor: (w) => (w.webUiAddress ? "Open web UI" : null), href: (w) => w.webUiAddress, width: 110 },
];
