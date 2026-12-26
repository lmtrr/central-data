import { Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import DetailGrid from "../../components/DetailGrid";
import DataTable, { type Col } from "../../components/DataTable";
import OpenLocation from "../../components/OpenLocation";
import DetailHeader from "../../components/DetailHeader";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import { copyOrReport } from "../../clipboard";
import { trackLoading } from "../../status";
import { type Query, sparkQuery } from "../spark/query";
import { clusterDetails, type EmrClusterDetail, label, logFolder } from "./clusters";
import { StepsTab } from "./StepsTab";

const DETAIL_TABS = ["Details", "Steps", "Instances"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];

interface EmrInstances {
  id: string;
  name: string | null;
  role: string | null;
  market: string | null;
  instanceTypes: string[];
  requested: number | null;
  running: number | null;
  state: string | null;
}

const INSTANCE_COLUMNS: Col<EmrInstances>[] = [
  { id: "name", header: "Name", accessor: (i) => i.name, width: 180 },
  { id: "role", header: "Role", accessor: (i) => label(i.role), width: 90 },
  { id: "market", header: "Market", accessor: (i) => label(i.market), width: 130 },
  { id: "types", header: "Instance types", accessor: (i) => i.instanceTypes.join(", "), width: 220 },
  { id: "requested", header: "Requested", kind: "number", accessor: (i) => i.requested, width: 100 },
  { id: "running", header: "Running", kind: "number", accessor: (i) => i.running, width: 90 },
  { id: "state", header: "State", kind: "status", accessor: (i) => i.state, width: 140 },
  { id: "id", header: "ID", accessor: (i) => i.id, width: 170 },
];

export function ClusterPane(props: {
  conn: () => Connection; id: string; name: string; tab: DetailTab; onTab: (tab: DetailTab) => void;
}) {
  // Only this request gives the log URI, so the header needs it for each tab.
  const detail = sparkQuery<EmrClusterDetail>(props.conn, "emr.cluster", () => ({ clusterId: props.id }));
  trackLoading(detail.loading);
  const logs = () => {
    const cluster = detail.data();
    return cluster && logFolder(cluster);
  };
  return (
    <div class="pane">
      <DetailHeader name={props.name} id={props.id}>
        <button onClick={() => copyOrReport(props.id)}><Copy size={13} /> Copy ID</button>
        <OpenLocation location={logs()} label="Open logs" />
      </DetailHeader>
      <Tabs tabs={DETAIL_TABS} active={props.tab} onSelect={props.onTab} />
      <Show when={props.tab === "Details"}><DetailsTab detail={detail} /></Show>
      <Show when={props.tab === "Steps"}><StepsTab conn={props.conn} clusterId={props.id} clusterLogs={logs()} /></Show>
      <Show when={props.tab === "Instances"}><InstancesTab conn={props.conn} clusterId={props.id} /></Show>
    </div>
  );
}

function DetailsTab(props: { detail: Query<EmrClusterDetail> }) {
  return (
    <>
      <Show when={props.detail.error()}>
        <div class="error-banner"><span class="msg">{props.detail.error()}</span><button onClick={props.detail.reload}>Retry</button></div>
      </Show>
      <Show when={props.detail.data()}>
        {(cluster) => <DetailGrid rows={clusterDetails(cluster())} />}
      </Show>
    </>
  );
}

function InstancesTab(props: { conn: () => Connection; clusterId: string }) {
  const instances = sparkQuery<EmrInstances[]>(props.conn, "emr.instances", () => ({ clusterId: props.clusterId }));
  return (
    <DataTable
      tableKey={`emr-instances:${props.conn().id}`}
      data={instances.data() ?? []}
      columns={INSTANCE_COLUMNS}
      rowKey={(i) => i.id}
      loading={instances.loading()}
      error={instances.error()}
      onRetry={instances.reload}
      emptyText="No instances"
    />
  );
}
