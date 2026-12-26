import { createSignal } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import type { Connection } from "../../connections/types";
import type { YarnAttempt } from "./YarnLogs";
import { APPS_STALE_MS, sparkQuery } from "../spark/query";

export function Attempts(props: { conn: () => Connection; appId: string }) {
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const attempts = sparkQuery<YarnAttempt[]>(
    props.conn, "yarn.application.attempts", () => ({ appId: props.appId }), APPS_STALE_MS);
  const columns: Col<YarnAttempt>[] = [
    { id: "id", header: "Attempt", kind: "number", accessor: (a) => a.id, width: 80 },
    { id: "node", header: "Node", accessor: (a) => a.nodeId || null, width: 220 },
    { id: "start", header: "Start time", kind: "date", accessor: (a) => a.startTime || null, width: 170 },
    { id: "finish", header: "Finish time", kind: "date", accessor: (a) => a.finishedTime || null, width: 170 },
    { id: "logs", header: "Logs", kind: "link", accessor: (a) => (a.logsLink ? "Open logs" : null), href: (a) => a.logsLink, width: 110 },
  ];
  return (
    <DataTable
      tableKey={`yarn-attempts:${props.conn().id}`}
      data={attempts.data() ?? []}
      columns={columns}
      rowKey={(a) => String(a.id)}
      loading={attempts.loading()}
      error={attempts.error()}
      onRetry={attempts.reload}
      emptyText="YARN has no attempts for this application"
      selectedKey={selectedId()}
      onSelect={(a) => setSelectedId(String(a.id))}
      hideChooser
    />
  );
}
