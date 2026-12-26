import type { Col } from "../../components/DataTable";

export interface FlinkVertex {
  id: string; name: string | null; status: string | null; parallelism: number | null; startTime: number | null;
  duration: number | null; recordsIn: number | null; bytesIn: number | null; recordsOut: number | null; bytesOut: number | null;
  busyPercent: number | null; backpressurePercent: number | null;
}

export interface FlinkException { name: string | null; time: number | null; task: string | null; stackTrace: string | null }

interface FlinkCheckpoint {
  id: number; status: string | null; kind: string; time: number | null; duration: number | null;
  stateSize: number | null; path: string | null; failure: string | null;
}

export interface FlinkCheckpoints { enabled: boolean; completed: number; failed: number; history: FlinkCheckpoint[] }

const loadColumn = (id: string, header: string, percent: (vertex: FlinkVertex) => number | null): Col<FlinkVertex> => ({
  id, header, kind: "usage", width: 160,
  accessor: (v) => (percent(v) == null ? null : `${percent(v)} %`),
  usage: (v) => ({ used: percent(v), total: 100 }),
});

export const VERTEX_COLUMNS: Col<FlinkVertex>[] = [
  { id: "name", header: "Name", accessor: (v) => v.name, width: 280, flexible: true },
  { id: "status", header: "Status", kind: "status", accessor: (v) => v.status, width: 120 },
  { id: "parallelism", header: "Parallelism", kind: "number", accessor: (v) => v.parallelism, width: 100 },
  loadColumn("busy", "Busy (max.)", (v) => v.busyPercent),
  loadColumn("backpressure", "Backpressure (max.)", (v) => v.backpressurePercent),
  { id: "recordsIn", header: "Records received", kind: "count", accessor: (v) => v.recordsIn, width: 140 },
  { id: "recordsOut", header: "Records sent", kind: "count", accessor: (v) => v.recordsOut, width: 120 },
  { id: "bytesIn", header: "Bytes received", kind: "bytes", accessor: (v) => v.bytesIn, width: 130 },
  { id: "bytesOut", header: "Bytes sent", kind: "bytes", accessor: (v) => v.bytesOut, width: 110 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (v) => v.startTime, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (v) => v.duration, width: 100 },
];

export const CHECKPOINT_COLUMNS: Col<FlinkCheckpoint>[] = [
  { id: "id", header: "ID", kind: "number", accessor: (c) => c.id, width: 70 },
  { id: "status", header: "Status", kind: "status", accessor: (c) => c.status, width: 120 },
  { id: "kind", header: "Type", accessor: (c) => c.kind, width: 110 },
  { id: "time", header: "Trigger time", kind: "date", accessor: (c) => c.time, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (c) => c.duration, width: 100 },
  { id: "stateSize", header: "State size", kind: "bytes", accessor: (c) => c.stateSize, width: 110 },
  { id: "path", header: "Path", accessor: (c) => c.path, width: 260 },
  { id: "failure", header: "Failure", accessor: (c) => c.failure, width: 260 },
];

/** The first line often tells only that the job does not restart. The reason is the last cause. */
export function lastCause(stackTrace: string | null): string | undefined {
  return [...(stackTrace ?? "").matchAll(/^Caused by: (.+)$/gm)].at(-1)?.[1];
}
