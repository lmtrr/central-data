import { createMemo, createSignal, Show } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import SplitPane from "../../components/SplitPane";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { confirmDialog } from "../../dialogs";
import type { StatusTone } from "../../format";
import { callSidecar } from "../../sidecar";
import { sortByName } from "../../sortOrder";
import { reportError, reportSuccess, runTask } from "../../status";
import { createServerSignal } from "../serverSignal";
import { queryClient, sparkQuery } from "../spark/query";
import { connectionParams } from "./params";
import KafkaPartitionsDialog from "./PartitionsDialog";
import TopicDetail, { type TopicTab } from "./TopicDetail";
import KafkaTopicDialog from "./TopicDialog";
import type { KafkaTopic, MessagePlace } from "./types";

function replicaState({ leaderless, underReplicated }: KafkaTopic): { text: string; tone: StatusTone } {
  if (leaderless > 0) return { text: `${leaderless} without a leader`, tone: "error" };
  if (underReplicated > 0) return { text: `${underReplicated} under-replicated`, tone: "pending" };
  return { text: "In sync", tone: "success" };
}

const TOPIC_COLUMNS: Col<KafkaTopic>[] = [
  { id: "name", header: "Name", accessor: (t) => t.name, width: 150 },
  { id: "replicas", header: "Replicas", kind: "status", accessor: (t) => replicaState(t).text, tone: (t) => replicaState(t).tone, width: 160 },
  { id: "partitions", header: "Partitions", kind: "number", accessor: (t) => t.partitions, width: 90 },
  { id: "replication", header: "Replication", kind: "number", accessor: (t) => t.replication, width: 100 },
];

interface TopicsTabProps {
  conn: () => Connection;
  /** The view shows this tab, but the view itself can be in the background. */
  open: boolean;
  visible: boolean;
  filter: string;
  onFilter: (filter: string) => void;
  selected: string | null;
  onSelect: (topic: string | null) => void;
  wantedPlace: MessagePlace | null;
  onPlaceShown: () => void;
  onShowTopic: (topic: string) => void;
  onOpenGroup: (groupId: string) => void;
}

export default function TopicsTab(props: TopicsTabProps) {
  const [showInternal, setShowInternal] = createSignal(false);
  const [createOpen, setCreateOpen] = createSignal(false);
  const [topicTab, setTopicTab] = createSignal<TopicTab>("Partitions");
  const [growing, setGrowing] = createServerSignal<KafkaTopic | null>(props.conn, null);
  const topics = sparkQuery<KafkaTopic[]>(props.conn, "kafka.topics", () => connectionParams(props.conn()), undefined, () => props.open);
  const isInternal = (name: string) => topics.data()?.find((t) => t.name === name)?.internal !== false;
  const rows = createMemo(() => sortByName(topics.data() ?? [], (t) => t.name).filter((t) => showInternal() || !t.internal));

  function forgetTopic(connId: string, name: string) {
    if (props.selected === name) props.onSelect(null);
    // Kafka deletes in the background, so the next answer can still contain the topic.
    queryClient.setQueriesData<KafkaTopic[]>({ queryKey: [connId, "kafka.topics"] },
      (list) => list?.filter((t) => t.name !== name));
    // A new topic with the same name must not show the partitions of the old one.
    queryClient.removeQueries({ queryKey: [connId, "kafka.topic", { topic: name }] });
  }

  async function deleteTopic(name: string) {
    const conn = props.conn();
    const confirmed = await confirmDialog({
      title: `Delete the topic "${name}"?`,
      message: "Kafka deletes the topic with all its messages. You cannot undo this.",
      confirmLabel: "Delete topic",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await runTask(`Deleting the topic ${name}…`, () =>
        callSidecar("kafka.topic.delete", { ...connExtras(conn), topic: name }, conn.id));
      reportSuccess(`Deleted the topic ${name}`);
      forgetTopic(conn.id, name);
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topics"] });
  }

  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter topics" value={props.filter} onChange={props.onFilter} />
        <label>
          <input type="checkbox" checked={showInternal()} onChange={(e) => setShowInternal(e.currentTarget.checked)} />
          Show internal topics
        </label>
        <button onClick={() => setCreateOpen(true)}>New topic…</button>
      </div>
      <Show when={createOpen()}>
        <KafkaTopicDialog conn={props.conn()} onCreated={props.onShowTopic} onClose={() => setCreateOpen(false)} />
      </Show>
      <Show when={growing()} keyed>
        {(topic) => (
          <KafkaPartitionsDialog conn={props.conn()} topic={topic.name} partitions={topic.partitions}
            // A late answer of the old servers must not close a dialog of the new servers.
            onClose={() => setGrowing((open) => (open === topic ? null : open))} />
        )}
      </Show>
      <SplitPane
        direction="horizontal"
        persistKey={`kafka-topics:${props.conn().id}`}
        defaultRatio={0.33}
        first={
          <DataTable
            tableKey={`kafka-topics:${props.conn().id}`}
            data={rows()}
            columns={TOPIC_COLUMNS}
            rowKey={(t) => t.name}
            loading={topics.loading()}
            error={topics.error()}
            onRetry={topics.reload}
            emptyText="No topics"
            filter={props.filter}
            selectedKey={props.selected}
            onSelect={(t) => props.onSelect(t.name)}
            rowMenu={(t) => t.internal ? [] : [
              { label: "Add Partitions…", onClick: () => setGrowing(t) },
              { label: "Delete Topic…", danger: true, onClick: () => void deleteTopic(t.name) },
            ]}
          />
        }
        second={
          <Show when={props.selected} keyed fallback={<div class="nothing">Select a topic to see its details</div>}>
            {(topic) => (
              <TopicDetail conn={props.conn} topic={topic} internal={isInternal(topic)} tab={topicTab()} onTab={setTopicTab}
                open={props.open} visible={props.visible} onOpenGroup={props.onOpenGroup}
                wantedPlace={props.wantedPlace} onPlaceShown={props.onPlaceShown} />
            )}
          </Show>
        }
      />
    </>
  );
}

