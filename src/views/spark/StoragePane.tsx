import DataTable, { type Col } from "../../components/DataTable";
import { LABELS } from "../../spark/labels";
import type { RddStorageInfo } from "../../spark/types";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import type { PaneProps } from "./common";

const RDD_COLUMNS: Col<RddStorageInfo>[] = [
  { id: "id", header: LABELS.rdd.id, kind: "number", accessor: (r) => r.id, width: 60 },
  { id: "name", header: LABELS.rdd.name, accessor: (r) => r.name, width: 240, flexible: true },
  { id: "storageLevel", header: LABELS.rdd.storageLevel, accessor: (r) => r.storageLevel, width: 180 },
  {
    id: "cached", header: LABELS.rdd.cachedPartitions, kind: "progress",
    accessor: (r) => r.numCachedPartitions, progressTotal: (r) => r.numPartitions, width: 140,
  },
  { id: "memoryUsed", header: LABELS.rdd.memoryUsed, kind: "bytes", accessor: (r) => r.memoryUsed, width: 110 },
  { id: "diskUsed", header: LABELS.rdd.diskUsed, kind: "bytes", accessor: (r) => r.diskUsed, width: 100 },
];

export default function StoragePane(props: PaneProps) {
  const rdds = sparkQuery<RddStorageInfo[]>(props.conn, "spark.storage", () => appParams(props.app), () => appDetailStaleMs(props.app));
  return (
    <DataTable
      tableKey={`spark-rdds:${props.conn().id}`}
      data={rdds.data() ?? []}
      columns={RDD_COLUMNS}
      rowKey={(r) => String(r.id)}
      loading={rdds.loading()}
      error={rdds.error()}
      onRetry={rdds.reload}
      emptyText="No cached RDDs"
    />
  );
}
