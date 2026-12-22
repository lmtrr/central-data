import { createSignal, onCleanup } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import DataTable, { type Col } from "../components/DataTable";
import type { Connection } from "../connections/types";
import { onRefreshRequest } from "../refresh";
import { sparkQuery } from "./spark/query";

interface S3Object { key?: string; Key?: string; size?: number; Size?: number; lastModified?: string; LastModified?: string }

const COLUMNS: Col<S3Object>[] = [
  { id: "key", header: "Key", accessor: (o) => o.key ?? o.Key, width: 420 },
  { id: "size", header: "Size", kind: "bytes", accessor: (o) => o.size ?? o.Size, width: 110 },
  { id: "lastModified", header: "Last Modified", kind: "date", accessor: (o) => o.lastModified ?? o.LastModified, width: 180 },
];

export default function S3View(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [prefix, setPrefix] = createSignal("");
  const objects = sparkQuery<S3Object[]>(conn, "s3.list", () => ({
    bucket: conn().s3?.bucket,
    region: conn().s3?.region,
    endpoint: conn().s3?.endpoint,
    prefix: prefix(),
  }));

  function refresh() {
    objects.reload();
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  return (
    <div class="editor">
      <div class="toolbar">
        <label>Prefix <input value={prefix()} onInput={(e) => setPrefix(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") refresh(); }} /></label>
        <button class="icon-btn" title="Refresh" onClick={refresh}><RefreshCw /></button>
      </div>
      <DataTable
        tableKey={`s3-objects:${conn().id}`}
        data={objects.data() ?? []}
        columns={COLUMNS}
        rowKey={(o) => o.key ?? o.Key ?? ""}
        loading={objects.loading()}
        error={objects.error()}
        onRetry={refresh}
        emptyText="No objects"
      />
    </div>
  );
}
