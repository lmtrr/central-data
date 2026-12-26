import { type Col, usageColumn } from "../../components/DataTable";

export interface FlinkOverview {
  version: string | null; taskManagers: number; slots: number; freeSlots: number;
  running: number; finished: number; cancelled: number; failed: number;
}

export interface FlinkTaskManager {
  id: string; slots: number | null; freeSlots: number | null; cpuCores: number | null; memory: number | null;
  managedMemory: number | null; lastHeartbeat: number | null;
}

const usedSlots = ({ slots, freeSlots }: FlinkTaskManager) =>
  ({ used: slots == null || freeSlots == null ? null : slots - freeSlots, total: slots });

export const TASK_MANAGER_COLUMNS: Col<FlinkTaskManager>[] = [
  { id: "id", header: "ID", accessor: (t) => t.id, width: 260 },
  usageColumn("slots", "Used slots", 140, usedSlots),
  { id: "cpuCores", header: "CPU cores", kind: "number", accessor: (t) => t.cpuCores, width: 100 },
  { id: "memory", header: "Physical memory", kind: "bytes", accessor: (t) => t.memory, width: 140 },
  { id: "managedMemory", header: "Managed memory", kind: "bytes", accessor: (t) => t.managedMemory, width: 140 },
  { id: "lastHeartbeat", header: "Last heartbeat", kind: "date", accessor: (t) => t.lastHeartbeat, width: 170 },
];
