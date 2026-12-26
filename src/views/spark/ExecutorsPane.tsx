import { createMemo } from "solid-js";
import DataTable, { type Col, usageColumn } from "../../components/DataTable";
import SummaryStrip, { type Metric } from "../../components/SummaryStrip";
import { LABELS } from "../../spark/labels";
import { formatBytes, formatUsage } from "../../format";
import type { ExecutorSummary } from "../../spark/types";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import { hasLog, type PaneProps, reportCount } from "./common";

// Dynamic allocation removes idle executors, so a dead executor is not an error.
const EXECUTOR_COLUMNS: Col<ExecutorSummary>[] = [
  { id: "id", header: LABELS.executor.id, accessor: (e) => e.id, width: 90 },
  { id: "address", header: LABELS.executor.address, accessor: (e) => e.address, width: 170 },
  { id: "active", header: LABELS.executor.active, kind: "status", accessor: (e) => (e.active ? "Active" : "Dead"),
    tone: (e) => (e.active ? "success" : "neutral"), width: 120 },
  usageColumn("memoryUsed", LABELS.executor.storageMemory, 210, (e) => ({ used: e.memoryUsed, total: e.maxMemory }), formatBytes),
  { id: "activeTasks", header: LABELS.executor.activeTasks, kind: "count", accessor: (e) => e.activeTasks, width: 100 },
  { id: "failedTasks", header: LABELS.executor.failedTasks, kind: "count", accessor: (e) => e.failedTasks, width: 100 },
  { id: "completedTasks", header: LABELS.executor.completedTasks, kind: "count", accessor: (e) => e.completedTasks, width: 130 },
  { id: "totalTasks", header: LABELS.executor.totalTasks, kind: "count", accessor: (e) => e.totalTasks, width: 90 },
  { id: "cores", header: LABELS.executor.cores, kind: "number", accessor: (e) => e.totalCores, width: 90 },
  { id: "diskUsed", header: LABELS.executor.diskUsed, kind: "bytes", accessor: (e) => e.diskUsed, width: 100 },
  { id: "taskTime", header: LABELS.executor.taskTime, kind: "duration", accessor: (e) => e.totalDuration, width: 100 },
  { id: "gcTime", header: LABELS.executor.gcTime, kind: "duration", accessor: (e) => e.totalGCTime, width: 90 },
  { id: "input", header: LABELS.executor.input, kind: "bytes", accessor: (e) => e.totalInputBytes, width: 100 },
  { id: "shuffleRead", header: LABELS.executor.shuffleRead, kind: "bytes", accessor: (e) => e.totalShuffleRead, width: 120 },
  { id: "shuffleWrite", header: LABELS.executor.shuffleWrite, kind: "bytes", accessor: (e) => e.totalShuffleWrite, width: 120 },
  { id: "removeReason", header: LABELS.executor.removeReason, accessor: (e) => e.removeReason, width: 260 },
];

export default function ExecutorsPane(props: PaneProps) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const metrics = createMemo<Metric[]>(() => {
    const list = executors.data() ?? [];
    const active = list.filter((e) => e.active);
    const sum = (value: (e: ExecutorSummary) => number | undefined) => active.reduce((total, e) => total + (value(e) ?? 0), 0);
    const dead = list.length - active.length;
    const failedTasks = list.reduce((total, e) => total + (e.failedTasks ?? 0), 0);
    const memory = { used: sum((e) => e.memoryUsed), total: sum((e) => e.maxMemory) };
    return [
      { label: "Active", value: String(active.length) },
      { label: "Dead", value: String(dead) },
      { label: "Cores", value: String(sum((e) => e.totalCores)) },
      { label: "Storage memory", value: formatUsage(memory.used, memory.total, formatBytes)!, ...memory },
      { label: "Tasks running", value: String(sum((e) => e.activeTasks)) },
      { label: "Failed tasks", value: String(failedTasks), tone: failedTasks > 0 ? "error" : undefined },
    ];
  });
  reportCount(props, "Executors", () => executors.data()?.length);
  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <SummaryStrip metrics={metrics()} />
      <DataTable
        tableKey={`spark-executors:${props.conn().id}`}
        data={executors.data() ?? []}
        columns={EXECUTOR_COLUMNS}
        rowKey={(e) => e.id}
        loading={executors.loading()}
        error={executors.error()}
        onRetry={executors.reload}
        emptyText="No executors"
        rowMenu={(e) => [{ label: "Open Log", disabled: !hasLog(e), onClick: () => props.onLogOpen?.(e.id) }]}
      />
    </div>
  );
}
