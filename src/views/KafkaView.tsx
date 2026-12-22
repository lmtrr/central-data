import { onCleanup } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import DataTable, { type Col } from "../components/DataTable";
import type { Connection } from "../connections/types";
import { onRefreshRequest } from "../refresh";
import { sparkQuery } from "./spark/query";

interface KafkaTopic { name: string; partitions?: number; numPartitions?: number }

const COLUMNS: Col<KafkaTopic>[] = [
  { id: "name", header: "Name", accessor: (t) => t.name, width: 320 },
  { id: "partitions", header: "Partitions", kind: "number", accessor: (t) => t.partitions ?? t.numPartitions, width: 100 },
];

export default function KafkaView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const topics = sparkQuery<KafkaTopic[]>(conn, "kafka.topics", () => ({
    bootstrapServers: conn().kafka?.bootstrapServers,
  }));

  function refresh() {
    topics.reload();
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  return (
    <div class="editor">
      <div class="toolbar">
        <button class="icon-btn" title="Refresh" onClick={refresh}><RefreshCw /></button>
      </div>
      <DataTable
        tableKey={`kafka-topics:${conn().id}`}
        data={topics.data() ?? []}
        columns={COLUMNS}
        rowKey={(t) => t.name}
        loading={topics.loading()}
        error={topics.error()}
        onRetry={refresh}
        emptyText="No topics"
      />
    </div>
  );
}
