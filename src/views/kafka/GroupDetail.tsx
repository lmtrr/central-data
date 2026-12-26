import { createMemo, createSignal, Show } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import SummaryStrip, { type Metric } from "../../components/SummaryStrip";
import type { Connection } from "../../connections/types";
import { counted, statusLabel } from "../../format";
import { sparkQuery } from "../spark/query";
import { groupTone } from "./groupList";
import KafkaResetDialog, { type GroupPlace } from "./ResetDialog";
import { connectionParams } from "./params";
import type { KafkaGroupOffset, MessagePlace, KafkaGroupDetail } from "./types";

// Kafka changes the offsets of a group only while the group has no members.
const EMPTY_GROUP_STATE = "Empty";

const OFFSET_COLUMNS: Col<KafkaGroupOffset>[] = [
  { id: "topic", header: "Topic", accessor: (o) => o.topic, width: 190, flexible: true },
  { id: "partition", header: "Partition", kind: "number", accessor: (o) => o.partition, width: 80 },
  { id: "lag", header: "Lag", kind: "count", accessor: (o) => o.lag, width: 80 },
  { id: "committed", header: "Committed", kind: "number", accessor: (o) => o.committed, width: 95 },
  { id: "end", header: "End offset", kind: "number", accessor: (o) => o.end, width: 95 },
  { id: "clientId", header: "Client", accessor: (o) => o.clientId, width: 180 },
];

function groupMetrics(group: KafkaGroupDetail, members: number | null | undefined): Metric[] {
  const lags = group.offsets.flatMap((o) => o.lag ?? []);
  const uncommitted = group.offsets.filter((o) => o.committed === null && o.end).length;
  const unknown = group.offsets.filter((o) => o.committed !== null && o.lag === null).length;
  return [
    { label: "State", value: statusLabel(group.state), tone: groupTone(group.state) },
    ...(members == null ? [] : [{ label: "Members", value: String(members) }]),
    { label: "Total lag", value: lags.length ? lags.reduce((sum, lag) => sum + lag, 0).toLocaleString() : "—" },
    ...(lags.length && unknown ? [{ label: "Unknown lag", value: counted(unknown, "partition") }] : []),
    ...(uncommitted ? [{ label: "No committed offset", value: counted(uncommitted, "partition") }] : []),
    ...(group.coordinator ? [{ label: "Coordinator", value: group.coordinator }] : []),
  ];
}

interface GroupDetailProps {
  conn: () => Connection;
  groupId: string;
  // The list of groups has the number of members, and the detail does not.
  members: number | null | undefined;
  onDelete: () => void;
  onShowTopic: (topic: string) => void;
  onShowMessages: (place: MessagePlace) => void;
}

export default function GroupDetail(props: GroupDetailProps) {
  const detail = sparkQuery<KafkaGroupDetail>(props.conn, "kafka.group", () => ({
    ...connectionParams(props.conn()), groupId: props.groupId,
  }));
  const [resetOpen, setResetOpen] = createSignal(false);
  const [resetPlace, setResetPlace] = createSignal<GroupPlace>();
  const committedTopics = createMemo(() =>
    [...new Set((detail.data()?.offsets ?? []).filter((o) => o.committed !== null).map((o) => o.topic))]);
  function openReset(place?: GroupPlace) {
    setResetPlace(place);
    setResetOpen(true);
  }
  const resetBlock = () => {
    const group = detail.data();
    if (!group) return "The details of the group are not loaded.";
    if (group.state !== EMPTY_GROUP_STATE) return "Stop the consumers of this group before you reset its offsets.";
    return committedTopics().length === 0 ? "This group has no committed offsets." : undefined;
  };
  return (
    <div class="pane">
      <div class="detail-header">
        <span class="app-name">{props.groupId}</span>
        <span class="detail-actions">
          {/* A disabled button gets no pointer events, so the hint is on its parent. */}
          <span title={resetBlock()}>
            <button disabled={!!resetBlock()} onClick={() => openReset()}>Reset offsets…</button>
          </span>
          <button class="danger" onClick={() => props.onDelete()}>Delete group…</button>
        </span>
      </div>
      <Show when={resetOpen()}>
        <KafkaResetDialog conn={props.conn()} groupId={props.groupId} topics={committedTopics()}
          place={resetPlace()} onClose={() => setResetOpen(false)} />
      </Show>
      <Show when={detail.data()}>
        {(group) => <SummaryStrip metrics={groupMetrics(group(), props.members)} />}
      </Show>
      <DataTable
        tableKey={`kafka-group-offsets:${props.conn().id}`}
        data={detail.data()?.offsets ?? []}
        columns={OFFSET_COLUMNS}
        rowKey={(o) => `${o.topic}:${o.partition}`}
        loading={detail.loading()}
        error={detail.error()}
        onRetry={detail.reload}
        emptyText="No committed offsets"
        onOpen={(o) => props.onShowTopic(o.topic)}
        rowMenu={(o) => [
          { label: "Open Topic", onClick: () => props.onShowTopic(o.topic) },
          {
            label: "Show Unread Messages",
            disabled: o.committed === null || !o.lag,
            onClick: () => props.onShowMessages({ topic: o.topic, partition: o.partition, offset: o.committed! }),
          },
          {
            label: "Reset Offset…",
            disabled: !!resetBlock(),
            onClick: () => openReset({ topic: o.topic, partition: o.partition, committed: o.committed }),
          },
        ]}
      />
    </div>
  );
}
