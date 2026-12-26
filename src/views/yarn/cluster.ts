import { type Col, usageColumn } from "../../components/DataTable";
import type { Metric } from "../../components/SummaryStrip";
import { formatBytes } from "../../format";

const BYTES_PER_MB = 1024 * 1024;
// The used capacity of a queue is over this value when the queue borrows from other queues.
const FULL_PERCENT = 100;

interface PartitionResources { memory?: number; vCores?: number }

export interface YarnMetrics {
  crossPartitionMetricsAvailable?: boolean;
  totalUsedResourcesAcrossPartition?: PartitionResources;
  totalClusterResourcesAcrossPartition?: PartitionResources;
  totalAllocatedContainersAcrossPartition?: number;
  appsRunning?: number;
  appsPending?: number;
  appsCompleted?: number;
  appsFailed?: number;
  allocatedMB?: number;
  totalMB?: number;
  allocatedVirtualCores?: number;
  totalVirtualCores?: number;
  containersAllocated?: number;
  activeNodes?: number;
  totalNodes?: number;
  unhealthyNodes?: number;
  lostNodes?: number;
}

/**
 * The usual totals have only the default partition. They also lose the free vcores when the memory is full.
 * The web page of YARN uses the same rule.
 */
export function clusterUse(m: YarnMetrics) {
  if (!m.crossPartitionMetricsAvailable) {
    return {
      usedMB: m.allocatedMB, totalMB: m.totalMB,
      usedCores: m.allocatedVirtualCores, totalCores: m.totalVirtualCores, containers: m.containersAllocated,
    };
  }
  const used = m.totalUsedResourcesAcrossPartition;
  const total = m.totalClusterResourcesAcrossPartition;
  return {
    usedMB: used?.memory, totalMB: total?.memory,
    usedCores: used?.vCores, totalCores: total?.vCores, containers: m.totalAllocatedContainersAcrossPartition,
  };
}

export interface YarnNode {
  id: string;
  state?: string;
  rack?: string;
  nodeHTTPAddress?: string;
  numContainers?: number;
  usedMemoryMB?: number;
  availMemoryMB?: number;
  usedVirtualCores?: number;
  availableVirtualCores?: number;
  version?: string;
  lastHealthUpdate?: number;
  healthReport?: string;
}

export interface YarnQueue {
  path: string;
  state?: string | null;
  capacity?: number | null;
  usedCapacity?: number | null;
  maxCapacity?: number | null;
  numApplications?: number | null;
  usedMemoryMB?: number | null;
  usedVCores?: number | null;
}

export interface PickedQueue { path: string; names: Set<string> }

/** The applications give the full path of their queue, or only its last part in old versions of YARN. */
export function pickQueue(path: string, queues: YarnQueue[]): PickedQueue {
  const inside = queues.map((q) => q.path).filter((p) => p === path || p.startsWith(`${path}.`));
  return { path, names: new Set(inside.flatMap((p) => [p, p.slice(p.lastIndexOf(".") + 1)])) };
}

export const megabytes = (mb: number | null | undefined) => (mb == null ? null : mb * BYTES_PER_MB);
const percent = (value: number | null | undefined) => (value == null ? null : `${value.toFixed(1)} %`);

const nodeTotal = (used: number | undefined, available: number | undefined) =>
  (used == null || available == null ? null : used + available);
const nodeMemory = (n: YarnNode) => ({
  used: megabytes(n.usedMemoryMB), total: megabytes(nodeTotal(n.usedMemoryMB, n.availMemoryMB)),
});
const nodeCores = (n: YarnNode) => ({
  used: n.usedVirtualCores, total: nodeTotal(n.usedVirtualCores, n.availableVirtualCores),
});

export const nodeProblem = (label: string, nodes: number | undefined): Metric[] =>
  (nodes ? [{ label, value: String(nodes), tone: "error" }] : []);

/** A node or a queue that runs is healthy. It has no end to wait for, as an application has. */
const serviceTone = ({ state }: { state?: string | null }) => (state === "RUNNING" ? "success" : undefined);

export const NODE_COLUMNS: Col<YarnNode>[] = [
  { id: "id", header: "Node", accessor: (n) => n.id, width: 132 },
  { id: "state", header: "State", kind: "status", accessor: (n) => n.state, tone: serviceTone, width: 110 },
  { id: "containers", header: "Containers", kind: "count", accessor: (n) => n.numContainers, width: 85 },
  usageColumn("memUsed", "Memory used", 185, nodeMemory, formatBytes),
  usageColumn("coresUsed", "VCores used", 125, nodeCores),
  { id: "rack", header: "Rack", accessor: (n) => n.rack, width: 130 },
  { id: "http", header: "HTTP address", kind: "link", accessor: (n) => n.nodeHTTPAddress, href: (n) => n.nodeHTTPAddress, width: 160 },
  { id: "version", header: "Version", accessor: (n) => n.version, width: 90 },
  { id: "health", header: "Last health update", kind: "date", accessor: (n) => n.lastHealthUpdate, width: 170 },
  { id: "healthReport", header: "Health report", accessor: (n) => n.healthReport, width: 260 },
];

export const QUEUE_COLUMNS: Col<YarnQueue>[] = [
  { id: "path", header: "Queue", accessor: (q) => q.path, width: 185 },
  { id: "state", header: "State", kind: "status", accessor: (q) => q.state, tone: serviceTone, width: 110 },
  { id: "capacity", header: "Capacity", accessor: (q) => percent(q.capacity), width: 85 },
  {
    id: "used", header: "Used", kind: "usage", accessor: (q) => percent(q.usedCapacity),
    usage: (q) => ({ used: q.usedCapacity, total: FULL_PERCENT }), width: 140,
  },
  { id: "max", header: "Max capacity", accessor: (q) => percent(q.maxCapacity), width: 105 },
  { id: "apps", header: "Applications", kind: "count", accessor: (q) => q.numApplications, width: 95 },
  { id: "memory", header: "Memory used", kind: "bytes", accessor: (q) => megabytes(q.usedMemoryMB), width: 100 },
  { id: "cores", header: "VCores used", kind: "number", accessor: (q) => q.usedVCores, width: 95 },
];
