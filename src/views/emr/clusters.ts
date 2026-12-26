import type { InfiniteData } from "@tanstack/solid-query";
import type { Detail } from "../../components/DetailGrid";
import type { Col } from "../../components/DataTable";
import { formatTime, statusLabel } from "../../format";
import { queryClient } from "../spark/query";
import type { Page } from "./pages";

export const STATE_FILTERS = ["Active", "Terminated", "Failed", "All"] as const;
export type StateFilter = (typeof STATE_FILTERS)[number];
const FILTER_STATES: Record<StateFilter, string[]> = {
  Active: ["STARTING", "BOOTSTRAPPING", "RUNNING", "WAITING", "TERMINATING"],
  Terminated: ["TERMINATED"],
  Failed: ["TERMINATED_WITH_ERRORS"],
  All: [],
};
export const CLUSTERS_METHOD = "emr.clusters";

export interface EmrCluster {
  id: string;
  name: string | null;
  state: string | null;
  stateReason: string | null;
  createdAt: string | null;
  readyAt: string | null;
  endedAt: string | null;
  normalizedInstanceHours: number | null;
}

export interface EmrClusterDetail extends Omit<EmrCluster, "normalizedInstanceHours"> {
  stateReasonCode: string | null;
  releaseLabel: string | null;
  applications: { name: string | null; version: string | null }[];
  logUri: string | null;
  masterPublicDns: string | null;
  autoTerminate: boolean | null;
  terminationProtected: boolean | null;
  serviceRole: string | null;
  instanceProfile: string | null;
  subnetId: string | null;
  availabilityZone: string | null;
  instanceCollectionType: string | null;
  tags: { key: string | null; value: string | null }[];
}
export interface ClusterPage extends Page { clusters: EmrCluster[] }
export type Timed<T> = T & { elapsed: number | null };

// A cluster that waits is ready for steps. In other services, WAITING means that resources are missing.
const clusterTone = (c: Pick<EmrCluster, "state">) => (c.state === "WAITING" ? "success" : undefined);

export const CLUSTER_COLUMNS: Col<Timed<EmrCluster>>[] = [
  { id: "name", header: "Name", accessor: (c) => c.name, width: 240, flexible: true },
  { id: "id", header: "ID", accessor: (c) => c.id, width: 150 },
  { id: "state", header: "State", kind: "status", accessor: (c) => c.state, tone: clusterTone, width: 180 },
  { id: "created", header: "Created", kind: "date", accessor: (c) => c.createdAt, width: 155 },
  { id: "elapsed", header: "Elapsed", kind: "duration", accessor: (c) => c.elapsed, width: 85 },
  { id: "hours", header: "Normalized hours", kind: "count", accessor: (c) => c.normalizedInstanceHours, width: 117 },
];

export const label = (code: string | null) => code && statusLabel(code);

export const text = (value: string | null) => value || "—";
const yesNo = (value: boolean | null) => (value === null ? "—" : value ? "Yes" : "No");

export function elapsed(start: string | null, end: string | null, now: number): number | null {
  if (!start) return null;
  return (end ? Date.parse(end) : now) - Date.parse(start);
}

export function clusterParams(filter: StateFilter): Record<string, unknown> {
  const states = FILTER_STATES[filter];
  return states.length > 0 ? { states } : {};
}

export function cachedFilterOf(connId: string, clusterId: string): StateFilter | undefined {
  return STATE_FILTERS.find((filter) => queryClient
    .getQueryData<InfiniteData<ClusterPage>>([connId, CLUSTERS_METHOD, clusterParams(filter)])
    ?.pages.some((page) => page.clusters.some((c) => c.id === clusterId)));
}

/** EMR writes the logs of a cluster to a folder with the ID of the cluster. */
export function logFolder(cluster: EmrClusterDetail): string | null {
  return cluster.logUri && `${cluster.logUri.replace(/\/$/, "")}/${cluster.id}/`;
}

export function clusterDetails(cluster: EmrClusterDetail): Detail[] {
  return [
    ["Cluster ID", cluster.id],
    ["State", text(cluster.state), { status: true, tone: clusterTone(cluster) }],
    ["State reason", [cluster.stateReasonCode, cluster.stateReason].filter(Boolean).join(": ") || "—", { wide: true }],
    ["Created", formatTime(cluster.createdAt)],
    ["Ready", formatTime(cluster.readyAt)],
    ["Ended", formatTime(cluster.endedAt)],
    ["Release", text(cluster.releaseLabel)],
    ["Applications", cluster.applications.map((a) => [a.name, a.version].filter(Boolean).join(" ")).join(", ") || "—", { wide: true }],
    ["Log URI", text(cluster.logUri), { wide: true }],
    ["Master public DNS", text(cluster.masterPublicDns)],
    ["Terminate after the last step", yesNo(cluster.autoTerminate)],
    ["Termination protection", yesNo(cluster.terminationProtected)],
    ["Service role", text(cluster.serviceRole)],
    ["Instance profile", text(cluster.instanceProfile)],
    ["Subnet", text(cluster.subnetId)],
    ["Availability zone", text(cluster.availabilityZone)],
    ["Instance collection", text(label(cluster.instanceCollectionType))],
    ["Tags", cluster.tags.map((tag) => `${tag.key} = ${tag.value ?? ""}`).join("\n") || "—", { wide: true }],
  ];
}
