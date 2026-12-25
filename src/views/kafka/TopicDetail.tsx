import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import type { StatusTone } from "../../format";
import { sparkQuery } from "../spark/query";
import ConfigPane from "./ConfigPane";
import { GROUP_COLUMNS, MissingGroupsNote, sortedGroups } from "./groupList";
import MessagesPane, { type LoadPartition } from "./MessagesPane";
import KafkaSendDialog from "./SendDialog";
import { connectionParams } from "./params";
import type { KafkaPartition, KafkaTopicDetail, KafkaGroupPage, MessagePlace, KafkaMessage } from "./types";

const TOPIC_TABS = ["Partitions", "Messages", "Consumers", "Config"] as const;
export type TopicTab = (typeof TOPIC_TABS)[number];

const offsetRange = ({ beginOffset, endOffset }: KafkaPartition) =>
  (beginOffset === null || endOffset === null ? null : endOffset - beginOffset);

function partitionTone({ leader, replicas, isr }: KafkaPartition): StatusTone {
  if (leader === null) return "error";
  return isr.length < replicas.length ? "pending" : "success";
}

const PARTITION_COLUMNS: Col<KafkaPartition>[] = [
  { id: "partition", header: "Partition", kind: "number", accessor: (p) => p.partition, width: 80 },
  { id: "leader", header: "Leader", kind: "number", accessor: (p) => p.leader, width: 65 },
  { id: "replicas", header: "Replicas", accessor: (p) => p.replicas.join(", "), width: 75 },
  { id: "isr", header: "In sync", kind: "status", accessor: (p) => p.isr.join(", ") || "None", tone: partitionTone, width: 90 },
  { id: "begin", header: "Begin offset", kind: "number", accessor: (p) => p.beginOffset, width: 95 },
  { id: "end", header: "End offset", kind: "number", accessor: (p) => p.endOffset, width: 90 },
  // A compaction or a transaction leaves gaps in the offsets.
  { id: "messages", header: "Messages (max.)", kind: "count", accessor: offsetRange, width: 115 },
];

interface TopicDetailProps {
  conn: () => Connection;
  topic: string;
  internal: boolean;
  tab: TopicTab;
  onTab: (tab: TopicTab) => void;
  open: boolean;
  visible: boolean;
  onOpenGroup: (groupId: string) => void;
  wantedPlace: MessagePlace | null;
  onPlaceShown: () => void;
}

export default function TopicDetail(props: TopicDetailProps) {
  const [sendOpen, setSendOpen] = createSignal(false);
  const [copied, setCopied] = createSignal<KafkaMessage | null>(null);
  const detail = sparkQuery<KafkaTopicDetail>(props.conn, "kafka.topic", () => ({
    ...connectionParams(props.conn()), topic: props.topic,
  }), undefined, () => props.open);
  const partitions = () => detail.data()?.partitions ?? [];
  const partitionIds = () => partitions().map((p) => p.partition);
  let loadPartition: LoadPartition = () => {};

  function showMessages({ partition }: KafkaPartition) {
    props.onTab("Messages");
    loadPartition(partition);
  }

  // The list of the partitions can load after the request.
  createEffect(() => {
    const place = props.wantedPlace;
    if (place?.topic !== props.topic || !partitionIds().includes(place.partition)) return;
    untrack(() => {
      props.onPlaceShown();
      props.onTab("Messages");
      loadPartition(place.partition, place.offset);
    });
  });

  return (
    <div class="pane">
      <div class="detail-header">
        <span class="app-name">{props.topic}</span>
        <Show when={!props.internal}>
          <span class="detail-actions"><button onClick={() => setSendOpen(true)}>Send message…</button></span>
        </Show>
      </div>
      <Show when={sendOpen()}>
        <KafkaSendDialog conn={props.conn()} topic={props.topic} partitions={partitionIds()} onClose={() => setSendOpen(false)} />
      </Show>
      <Show when={copied()} keyed>
        {(message) => (
          <KafkaSendDialog conn={props.conn()} topic={props.topic} partitions={partitionIds()} copyOf={message} onClose={() => setCopied(null)} />
        )}
      </Show>
      <Tabs tabs={TOPIC_TABS} active={props.tab} onSelect={props.onTab} />
      <Show when={props.tab === "Partitions"}>
        <DataTable
          tableKey={`kafka-partitions:${props.conn().id}`}
          data={partitions()}
          columns={PARTITION_COLUMNS}
          rowKey={(p) => String(p.partition)}
          loading={detail.loading()}
          error={detail.error()}
          onRetry={detail.reload}
          emptyText="No partitions"
          onOpen={showMessages}
          rowMenu={(p) => [{ label: "Show Messages", onClick: () => showMessages(p) }]}
        />
      </Show>
      {/* This pane stays mounted, so the loaded messages stay when the user opens another tab. */}
      <div class="table-host" style={{ display: props.tab === "Messages" ? undefined : "none" }}>
        <MessagesPane
          conn={props.conn}
          topic={props.topic}
          partitions={partitionIds()}
          visible={props.visible && props.tab === "Messages"}
          onReady={(load) => { loadPartition = load; }}
          onSendCopy={props.internal ? undefined : setCopied}
        />
      </div>
      <Show when={props.tab === "Consumers"}>
        <TopicConsumers conn={props.conn} topic={props.topic} open={props.open} onOpenGroup={props.onOpenGroup} />
      </Show>
      <Show when={props.tab === "Config"}>
        <ConfigPane conn={props.conn} topic={props.topic} internal={props.internal} detail={detail} />
      </Show>
    </div>
  );
}

function TopicConsumers(props: { conn: () => Connection; topic: string; open: boolean; onOpenGroup: (groupId: string) => void }) {
  const [selected, setSelected] = createSignal<string | null>(null);
  const groups = sparkQuery<KafkaGroupPage>(props.conn, "kafka.groups", () => ({
    ...connectionParams(props.conn()), topic: props.topic,
  }), undefined, () => props.open);
  const rows = createMemo(() => sortedGroups(groups.data()));
  return (
    <>
      <MissingGroupsNote page={groups.data()} />
      <DataTable
        tableKey={`kafka-consumers:${props.conn().id}`}
        data={rows()}
        columns={GROUP_COLUMNS}
        rowKey={(g) => g.groupId}
        loading={groups.loading()}
        error={groups.error()}
        onRetry={groups.reload}
        emptyText="No consumer group reads this topic"
        selectedKey={selected()}
        onSelect={(g) => setSelected(g.groupId)}
        onOpen={(g) => props.onOpenGroup(g.groupId)}
        rowMenu={(g) => [{ label: "Open Consumer Group", onClick: () => props.onOpenGroup(g.groupId) }]}
      />
    </>
  );
}
