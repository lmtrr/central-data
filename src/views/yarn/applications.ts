import type { Col } from "../../components/DataTable";
import type { Detail } from "../../components/DetailGrid";
import { formatBytes, formatDuration, formatTime } from "../../format";
import { megabytes } from "./cluster";

export const APP_STATES = ["All", "Active", "Finished", "Failed"] as const;
export type AppStateFilter = (typeof APP_STATES)[number];
const SPARK_TYPE = "SPARK";
const ENDED_STATES = new Set(["FINISHED", "FAILED", "KILLED"]);

export const isActive = (app: YarnApp) => !ENDED_STATES.has(app.state ?? "");
export const isSpark = (app: YarnApp) => app.applicationType?.toUpperCase() === SPARK_TYPE;

export function inState(app: YarnApp, filter: AppStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return isActive(app);
  // An application can end normally and report a failure in its final status.
  const failed = [app.state, app.finalStatus].some((s) => s === "FAILED" || s === "KILLED");
  return !isActive(app) && failed === (filter === "Failed");
}

export interface YarnApp {
  id: string;
  name?: string | null;
  user?: string | null;
  queue?: string | null;
  state?: string | null;
  finalStatus?: string | null;
  progress: number;
  startedTime: number;
  finishedTime?: number;
  elapsedTime: number;
  applicationType?: string | null;
  trackingUrl?: string | null;
  diagnostics?: string | null;
  amHostHttpAddress?: string | null;
  allocatedMB?: number;
  allocatedVCores?: number;
  runningContainers?: number;
  memorySeconds?: number;
  vcoreSeconds?: number;
}
// YARN gives the start time 0 for an application that its access rules hide from the user.
const startOf = (app: YarnApp) => app.startedTime || null;
// An application that ended has the value -1.
const countOf = (app: YarnApp, value: number | undefined) => (!app.startedTime || value == null || value < 0 ? null : value);
const elapsedOf = (app: YarnApp) => (app.startedTime ? app.elapsedTime : null);

export const APP_COLUMNS: Col<YarnApp>[] = [
  { id: "id", header: "ID", accessor: (a) => a.id, width: 240 },
  { id: "name", header: "Name", accessor: (a) => a.name, width: 170, flexible: true },
  { id: "user", header: "User", accessor: (a) => a.user, width: 80 },
  { id: "queue", header: "Queue", accessor: (a) => a.queue, width: 100 },
  { id: "state", header: "State", kind: "status", accessor: (a) => a.state, width: 110 },
  { id: "finalStatus", header: "Final status", kind: "status", accessor: (a) => a.finalStatus, width: 120 },
  { id: "progress", header: "Progress", kind: "progress", accessor: (a) => Math.round(a.progress), width: 120 },
  { id: "startedTime", header: "Start time", kind: "date", accessor: startOf, width: 170 },
  { id: "elapsedTime", header: "Elapsed", kind: "duration", accessor: elapsedOf, width: 100 },
  { id: "applicationType", header: "Type", accessor: (a) => a.applicationType, width: 90 },
];

export function appDetails(app: YarnApp): Detail[] {
  const text = (value: unknown) => (value == null || value === "" ? "—" : String(value));
  // The diagnostics tell why an application waits or failed.
  const diagnostics: Detail[] = app.diagnostics?.trim() ? [["Diagnostics", app.diagnostics.trim(), { wide: true }]] : [];
  return [
    ...diagnostics,
    ["Application ID", app.id],
    ["Name", text(app.name)],
    ["User", text(app.user)],
    ["Queue", text(app.queue)],
    ["Type", text(app.applicationType)],
    ["State", text(app.state), { status: true }],
    ["Final status", text(app.finalStatus), { status: true }],
    ["Start time", formatTime(startOf(app))],
    ["Finish time", formatTime(app.finishedTime || null)],
    ["Elapsed", formatDuration(elapsedOf(app))],
    ["Tracking URL", text(app.trackingUrl), { wide: true }],
    ["Application master", text(app.amHostHttpAddress)],
    ["Running containers", text(countOf(app, app.runningContainers))],
    ["Allocated memory", formatBytes(megabytes(countOf(app, app.allocatedMB)))],
    ["Allocated VCores", text(countOf(app, app.allocatedVCores))],
    ["Memory use (MB-seconds)", text(app.memorySeconds)],
    ["CPU use (VCore-seconds)", text(app.vcoreSeconds)],
  ];
}
