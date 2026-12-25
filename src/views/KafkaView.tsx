import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show, untrack } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import FilterInput from "../components/FilterInput";
import DataTable, { type Col } from "../components/DataTable";
import { useMonitorActions } from "../components/MonitorActions";
import PaneHeader from "../components/PaneHeader";
import DetailHeader from "../components/DetailHeader";
import SplitPane from "../components/SplitPane";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { copyOrReport } from "../clipboard";
import { confirmDialog } from "../dialogs";
import { counted, formatTime, parseDateTimeInput, showsUtc, statusLabel, type StatusTone } from "../format";
import { callSidecar } from "../sidecar";
import { sortByName } from "../sortOrder";
import { reportError, reportSuccess, runTask } from "../status";
import { onAppSelection, state } from "../store";
import KafkaPartitionsDialog from "./KafkaPartitionsDialog";
import KafkaResetDialog, { type GroupPlace } from "./KafkaResetDialog";
import KafkaSendDialog from "./KafkaSendDialog";
import KafkaSettingDialog, { type KafkaConfig } from "./KafkaSettingDialog";
import KafkaTopicDialog from "./KafkaTopicDialog";
import { settingMeaning } from "./kafkaSettingMeaning";
import { createServerSignal, serverAddress } from "./serverSignal";
import { type Query, queryClient, sparkQuery } from "./spark/query";

type ViewTab = "Topics" | "Consumer groups" | "Schemas";
const TOPIC_TABS = ["Partitions", "Messages", "Consumers", "Config"] as const;
type TopicTab = (typeof TOPIC_TABS)[number];

const START_POSITIONS = [
  { value: "latest", label: "Latest" },
  { value: "follow", label: "Follow new" },
  { value: "earliest", label: "Earliest" },
  { value: "offset", label: "From offset" },
  { value: "time", label: "From time" },
] as const;
type StartPosition = (typeof START_POSITIONS)[number]["value"];

const FOLLOW_INTERVAL_MS = 2000;
const LIMITS = [50, 100, 200, 500];
const ALL_PARTITIONS = "";
const CELL_PREVIEW_CHARS = 200;
// Kafka changes the offsets of a group only while the group has no members.
const EMPTY_GROUP_STATE = "Empty";

interface KafkaTopic {
  name: string;
  partitions: number;
  replication: number;
  internal: boolean;
  underReplicated: number;
  leaderless: number;
}

interface KafkaPartition {
  partition: number;
  leader: number | null;
  replicas: number[];
  isr: number[];
  beginOffset: number | null;
  endOffset: number | null;
}

interface KafkaTopicDetail {
  partitions: KafkaPartition[];
  configs: KafkaConfig[];
  configError?: string;
}

interface KafkaGroup { groupId: string; state: string | null; members: number | null; lag: number | null }

interface KafkaGroupPage { groups: KafkaGroup[]; complete: boolean }

interface KafkaGroupOffset {
  topic: string;
  partition: number;
  committed: number | null;
  end: number | null;
  lag: number | null;
  clientId: string | null;
}

/** The place of a message that the view must show. */
interface MessagePlace { topic: string; partition: number; offset: number }

interface KafkaGroupDetail { state: string; coordinator: string | null; offsets: KafkaGroupOffset[] }

interface KafkaSchema { id: number; version: number; versions: number[]; type: string; schema: string; references: string[] }

interface KafkaMessage {
  partition: number;
  offset: number;
  timestamp: number | null;
  key: string | null;
  value: string | null;
  headers: { key: string; value: string | null; binary: boolean }[];
  keyBinary: boolean;
  valueBinary: boolean;
  truncated: boolean;
  // The format and the ID of the schema, for example "Avro, ID 5".
  keySchema?: string | null;
  valueSchema?: string | null;
}

interface KafkaMessagePage {
  messages: KafkaMessage[];
  complete: boolean;
  scanned: number;
  leaderless?: number[];
  registryError?: string | null;
}

function missingReason({ complete, leaderless = [] }: KafkaMessagePage): string {
  const reasons = complete ? [] : ["The time limit ended."];
  if (leaderless.length === 1) reasons.push(`Partition ${leaderless[0]} has no leader.`);
  if (leaderless.length > 1) reasons.push(`Partitions ${leaderless.join(", ")} have no leader.`);
  return reasons.join(" ");
}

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

const CONFIG_COLUMNS: Col<KafkaConfig>[] = [
  { id: "name", header: "Name", accessor: (c) => c.name, width: 220 },
  { id: "value", header: "Value", accessor: (c) => c.value, width: 200, flexible: true },
  { id: "meaning", header: "Meaning", accessor: (c) => settingMeaning(c.name, c.value) ?? "", width: 100 },
  { id: "origin", header: "Set by", accessor: (c) => (c.ofTopic ? "Topic" : "Broker"), width: 90 },
];

const GROUP_TONES: Record<string, StatusTone> = {
  Stable: "success",
  PreparingRebalance: "running",
  CompletingRebalance: "running",
  Assigning: "running",
  Reconciling: "running",
  Dead: "error",
};
const groupTone = (state: string | null): StatusTone => GROUP_TONES[state ?? ""] ?? "neutral";

const GROUP_COLUMNS: Col<KafkaGroup>[] = [
  { id: "groupId", header: "Group", accessor: (g) => g.groupId, width: 180, flexible: true },
  { id: "lag", header: "Lag", kind: "count", accessor: (g) => g.lag, width: 80 },
  { id: "state", header: "State", kind: "status", accessor: (g) => g.state, tone: (g) => groupTone(g.state), width: 170 },
  { id: "members", header: "Members", kind: "number", accessor: (g) => g.members, width: 90 },
];

const OFFSET_COLUMNS: Col<KafkaGroupOffset>[] = [
  { id: "topic", header: "Topic", accessor: (o) => o.topic, width: 190, flexible: true },
  { id: "partition", header: "Partition", kind: "number", accessor: (o) => o.partition, width: 80 },
  { id: "lag", header: "Lag", kind: "count", accessor: (o) => o.lag, width: 80 },
  { id: "committed", header: "Committed", kind: "number", accessor: (o) => o.committed, width: 95 },
  { id: "end", header: "End offset", kind: "number", accessor: (o) => o.end, width: 95 },
  { id: "clientId", header: "Client", accessor: (o) => o.clientId, width: 180 },
];

const MESSAGE_COLUMNS: Col<KafkaMessage>[] = [
  { id: "partition", header: "Partition", kind: "number", accessor: (m) => m.partition, width: 80 },
  { id: "offset", header: "Offset", kind: "number", accessor: (m) => m.offset, width: 95 },
  { id: "timestamp", header: "Time", kind: "date", accessor: (m) => m.timestamp, width: 150 },
  { id: "key", header: "Key", accessor: (m) => m.key, maxChars: CELL_PREVIEW_CHARS, width: 110 },
  { id: "value", header: "Value", accessor: (m) => m.value, maxChars: CELL_PREVIEW_CHARS, width: 320 },
];

const SUBJECT_COLUMNS: Col<string>[] = [{ id: "subject", header: "Subject", accessor: (s) => s, width: 300 }];

const messageKey = (m: KafkaMessage) => `${m.partition}:${m.offset}`;

const MAX_JSON_DEPTH = 20;
const JSON_TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"|\{\s*\}|\[\s*\]|[{}[\],:]|\s+/g;

/** Returns null when the text is not a JSON object or array, or when its nesting is too deep to show. */
function prettyJson(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return null;
  } catch {
    return null;
  }
  // JSON.stringify would change numbers that are larger than 2^53, so only the spaces change here.
  let depth = 0;
  let tooDeep = false;
  const newLine = () => `\n${"  ".repeat(depth)}`;
  const pretty = text.replace(JSON_TOKENS, (token) => {
    tooDeep ||= depth > MAX_JSON_DEPTH;
    if (tooDeep) return "";
    if (token.startsWith('"')) return token;
    if (!token.trim()) return "";
    if (token.length > 1) return token[0] + token[token.length - 1];
    switch (token) {
      case "{": case "[": depth++; return token + newLine();
      case "}": case "]": depth--; return newLine() + token;
      case ",": return token + newLine();
      default: return `${token} `;
    }
  });
  return tooDeep ? null : pretty;
}

function connectionParams(conn: Connection) {
  return { bootstrapServers: conn.kafka?.bootstrapServers };
}

// These params are in the key of the cache, so a new address does not show the old schemas.
const registryParams = (conn: Connection) => ({ schemaRegistryUrl: conn.kafka?.schemaRegistryUrl });

function Nothing(props: { children: JSX.Element }) {
  return <div class="nothing">{props.children}</div>;
}

export default function KafkaView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<ViewTab>("Topics");
  const tabs = (): ViewTab[] =>
    ["Topics", "Consumer groups", ...(conn().kafka?.schemaRegistryUrl ? ["Schemas" as const] : [])];
  // The user can remove the registry while its tab is open.
  const active = () => (tabs().includes(tab()) ? tab() : "Topics");
  // A second try doubles the time until the user sees that a broker is down.
  queryClient.setQueryDefaults([props.conn.id], { retry: false });

  useMonitorActions(props.tabKey, () => conn().id);

  const [selectedGroup, setSelectedGroup] = createServerSignal<string | null>(conn, null);
  // The groups tab mounts again with an empty filter, so its filter cannot hide the group.
  function openGroup(groupId: string) {
    setSelectedGroup(groupId);
    setTab("Consumer groups");
  }

  const [selectedSubject, setSelectedSubject] = createServerSignal<string | null>(conn, null);
  const [topicFilter, setTopicFilter] = createSignal("");
  const [selectedTopic, setSelectedTopic] = createServerSignal<string | null>(conn, null);
  const [wantedPlace, setWantedPlace] = createServerSignal<MessagePlace | null>(conn, null);
  function selectTopic(name: string | null) {
    setWantedPlace(null);
    setSelectedTopic(name);
  }
  function showTopic(name: string) {
    setTab("Topics");
    setTopicFilter("");
    selectTopic(name);
  }
  function showMessagesFrom(place: MessagePlace) {
    showTopic(place.topic);
    setWantedPlace(place);
  }
  onAppSelection(props.conn.id, showTopic);

  return (
    <div class="editor">
      <Tabs tabs={tabs()} active={active()} onSelect={setTab} />
      {/* The topics stay in the DOM, so the loaded messages and the filters are not lost. */}
      <div class="pane" style={{ display: active() === "Topics" ? undefined : "none" }}>
        <TopicsTab
          conn={conn}
          open={active() === "Topics"}
          visible={state.activeTab === props.tabKey && active() === "Topics"}
          filter={topicFilter()}
          onFilter={setTopicFilter}
          selected={selectedTopic()}
          onSelect={selectTopic}
          wantedPlace={wantedPlace()}
          onPlaceShown={() => setWantedPlace(null)}
          onShowTopic={showTopic}
          onOpenGroup={openGroup}
        />
      </div>
      <Show when={active() === "Consumer groups"}><GroupsTab conn={conn} selected={selectedGroup()} onSelect={setSelectedGroup}
        onShowTopic={showTopic} onShowMessages={showMessagesFrom} /></Show>
      <Show when={active() === "Schemas"}><SchemasTab conn={conn} selected={selectedSubject()} onSelect={setSelectedSubject} /></Show>
    </div>
  );
}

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

function TopicsTab(props: TopicsTabProps) {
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
          <Show when={props.selected} keyed fallback={<Nothing>Select a topic to see its details</Nothing>}>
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

function TopicDetail(props: TopicDetailProps) {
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

interface ConfigPaneProps {
  conn: () => Connection;
  topic: string;
  internal: boolean;
  detail: Query<KafkaTopicDetail>;
}

function ConfigPane(props: ConfigPaneProps) {
  const [addOpen, setAddOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<KafkaConfig | null>(null);
  const configError = () => props.detail.data()?.configError;

  async function resetSetting(name: string) {
    const { topic } = props;
    const conn = props.conn();
    const params = { ...connExtras(conn), topic, name };
    const confirmed = await confirmDialog({
      title: `Reset the setting "${name}"?`,
      message: `The topic ${topic} then uses the default value of the broker.`,
      confirmLabel: "Reset setting",
    });
    if (!confirmed) return;
    try {
      await runTask(`Resetting the setting ${name}…`, () => callSidecar("kafka.topic.setConfig", params, conn.id));
      reportSuccess(`Reset the setting ${name} of the topic ${topic}`);
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic", { topic }] });
  }

  return (
    <>
      <Show when={!props.internal}>
        <div class="toolbar"><button onClick={() => setAddOpen(true)}>Add setting…</button></div>
      </Show>
      <Show when={addOpen()}>
        <KafkaSettingDialog conn={props.conn()} topic={props.topic} onClose={() => setAddOpen(false)} />
      </Show>
      <Show when={editing()} keyed>
        {(setting) => <KafkaSettingDialog conn={props.conn()} topic={props.topic} setting={setting} onClose={() => setEditing(null)} />}
      </Show>
      <DataTable
        tableKey={`kafka-config:${props.conn().id}`}
        data={props.detail.data()?.configs ?? []}
        columns={CONFIG_COLUMNS}
        rowKey={(c) => c.name}
        loading={props.detail.loading()}
        error={props.detail.error() ?? (configError() ? `Cannot read the config: ${configError()}` : null)}
        onRetry={props.detail.reload}
        emptyText="All settings have their default values"
        onOpen={props.internal ? undefined : setEditing}
        rowMenu={(c) => props.internal ? [] : [
          { label: "Edit…", onClick: () => setEditing(c) },
          ...(c.ofTopic ? [{ label: "Reset to Default…", onClick: () => void resetSetting(c.name) }] : []),
        ]}
      />
    </>
  );
}

function MissingGroupsNote(props: { page: KafkaGroupPage | null }) {
  return (
    <Show when={props.page?.complete === false}>
      <div class="console-note">Some consumer groups are missing. At least one broker did not answer.</div>
    </Show>
  );
}

const sortedGroups = (page: KafkaGroupPage | null | undefined) => sortByName(page?.groups ?? [], (g) => g.groupId);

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

function copyMessages(messages: KafkaMessage[]) {
  copyOrReport(messages.map((m) => JSON.stringify(m)).join("\n"));
}

function createDocumentVisible(): () => boolean {
  const isVisible = () => document.visibilityState !== "hidden";
  const [visible, setVisible] = createSignal(isVisible());
  const update = () => setVisible(isVisible());
  document.addEventListener("visibilitychange", update);
  onCleanup(() => document.removeEventListener("visibilitychange", update));
  return visible;
}

/** The send dialog sends text only, so a copy of a different message would not be the same message. */
function canSendCopy(m: KafkaMessage): boolean {
  if (m.truncated || m.keyBinary || m.valueBinary || m.keySchema || m.valueSchema || m.key === "") return false;
  return m.headers.every((h) => !h.binary && h.value !== null);
}

type LoadPartition = (partition: number, offset?: number) => void;

interface MessagesPaneProps {
  conn: () => Connection;
  topic: string;
  partitions: number[];
  visible: boolean;
  onReady: (loadPartition: LoadPartition) => void;
  onSendCopy?: (message: KafkaMessage) => void;
}

function MessagesPane(props: MessagesPaneProps) {
  const [partition, setPartition] = createSignal(ALL_PARTITIONS);
  const [from, setFrom] = createSignal<StartPosition>("latest");
  const [offset, setOffset] = createSignal("0");
  const [time, setTime] = createSignal("");
  const [contains, setContains] = createSignal("");
  const [searched, setSearched] = createSignal("");
  const [limit, setLimit] = createSignal(LIMITS[0]);
  const [page, setPage] = createSignal<KafkaMessagePage | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [changed, setChanged] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // This is the message and not its key, because its detail stays open when newer messages push it out of the list.
  const [selected, setSelected] = createSignal<KafkaMessage | null>(null);
  const [following, setFollowing] = createSignal(false);
  const [pollDue, setPollDue] = createSignal(false);
  const documentVisible = createDocumentVisible();
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let latestRequest = 0;
  const messages = () => page()?.messages ?? [];
  const selectedKey = () => {
    const message = selected();
    return message && messageKey(message);
  };
  const startValid = () => {
    if (from() === "offset") return /^\d+$/.test(offset().trim());
    return from() !== "time" || parseDateTimeInput(time()) !== null;
  };
  const note = () => {
    const loaded = page();
    if (!loaded) return null;
    const reason = missingReason(loaded);
    if (!searched()) return reason ? `Some messages are missing. ${reason}` : null;
    const read = `Read ${counted(loaded.scanned, "message")} to find "${searched()}".`;
    return !reason ? read : `${read} The search is not complete. ${reason}`;
  };

  function requestMessages(text: string) {
    return callSidecar<KafkaMessagePage>("kafka.messages", {
      ...connExtras(props.conn()),
      topic: props.topic,
      ...(partition() === ALL_PARTITIONS ? {} : { partition: Number(partition()) }),
      from: from() === "follow" ? "latest" : from(),
      ...(from() === "offset" ? { offset: Number(offset()) } : {}),
      ...(from() === "time" ? { time: parseDateTimeInput(time()) } : {}),
      ...(text ? { contains: text } : {}),
      limit: limit(),
    }, props.conn().id);
  }

  function showPage(next: KafkaMessagePage | null) {
    setPage(next);
    if (following()) return;
    const key = selectedKey();
    setSelected(messages().find((m) => messageKey(m) === key) ?? null);
  }

  async function readMessages() {
    const request = ++latestRequest;
    const isOld = () => request !== latestRequest;
    const text = contains().trim();
    try {
      const answer = await requestMessages(text);
      if (isOld()) return;
      showPage(answer);
      setSearched(text);
      if (following()) pollTimer = setTimeout(() => setPollDue(true), FOLLOW_INTERVAL_MS);
    } catch (e) {
      if (isOld()) return;
      showPage(null);
      setError(String(e));
      stopFollowing();
    }
    setLoading(false);
  }

  // A search can take 20 seconds. After a change of the fields, a new load can replace it.
  const waiting = () => loading() && !changed();

  function load() {
    setLoading(true);
    setChanged(false);
    setError(null);
    setSelected(null);
    setFollowing(from() === "follow");
    void readMessages();
  }

  function stopFollowing() {
    if (!following()) return;
    clearTimeout(pollTimer);
    latestRequest++;
    setPollDue(false);
    setFollowing(false);
    setLoading(false);
  }

  createEffect(on(() => pollDue() && props.visible && documentVisible(), (ready) => {
    if (!ready) return;
    setPollDue(false);
    void readMessages();
  }));

  // The store changes a connection in place, so only its content shows an edit. A rename does not change the requests.
  const connectionContent = createMemo(() => JSON.stringify(connExtras(props.conn())));
  createEffect(on([partition, from, offset, time, contains, limit, connectionContent], () => {
    setChanged(true);
    stopFollowing();
  }, { defer: true }));
  onCleanup(stopFollowing);
  props.onReady((id, firstOffset) => {
    setPartition(String(id));
    if (firstOffset !== undefined) {
      setFrom("offset");
      setOffset(String(firstOffset));
      setContains("");
    }
    if (!startValid()) setFrom("latest");
    load();
  });

  return (
    <>
      <form class="toolbar" onSubmit={(e) => { e.preventDefault(); if (following()) stopFollowing(); else load(); }}>
        <select aria-label="Partition" value={partition()} onChange={(e) => setPartition(e.currentTarget.value)}>
          <option value={ALL_PARTITIONS}>All partitions</option>
          <For each={props.partitions}>{(p) => <option value={String(p)}>Partition {p}</option>}</For>
        </select>
        <select aria-label="Start position" value={from()} onChange={(e) => setFrom(e.currentTarget.value as StartPosition)}>
          <For each={START_POSITIONS}>{(s) => <option value={s.value}>{s.label}</option>}</For>
        </select>
        <Show when={from() === "offset"}>
          <input aria-label="Offset" type="number" min="0" value={offset()} onInput={(e) => setOffset(e.currentTarget.value)} />
        </Show>
        <Show when={from() === "time"}>
          <input aria-label="Start time" type="datetime-local" step="1" value={time()} onInput={(e) => setTime(e.currentTarget.value)} />
          <Show when={showsUtc()}><span class="cf-hint">UTC</span></Show>
        </Show>
        <FilterInput placeholder="Find text" label="Contains" title="Only messages with this text in the key or the value" value={contains()} onChange={setContains} />
        <select aria-label="Limit" value={String(limit())} onChange={(e) => setLimit(Number(e.currentTarget.value))}>
          <For each={LIMITS}>{(n) => <option value={String(n)}>{n} messages</option>}</For>
        </select>
        <button class="primary" type="submit" disabled={!following() && (waiting() || !startValid())}>
          {following() ? "Stop" : waiting() ? "Loading…" : "Load"}
        </button>
      </form>
      <Show when={note()}>
        <div class="console-note">{note()}</div>
      </Show>
      <Show when={page()?.registryError}>
        {(reason) => <div class="console-note">The schema registry failed, so some messages are not decoded. {reason()}</div>}
      </Show>
      <SplitPane
        direction="vertical"
        persistKey={`kafka-messages:${props.conn().id}`}
        defaultRatio={0.55}
        open={!!selected()}
        onClose={() => setSelected(null)}
        first={
          <DataTable
            tableKey={`kafka-messages:${props.conn().id}`}
            data={messages()}
            columns={MESSAGE_COLUMNS}
            rowKey={messageKey}
            loading={loading()}
            error={error()}
            onRetry={load}
            emptyText={page() ? (searched() ? "No message has this text" : "No messages") : "Click Load to read messages"}
            selectedKey={selectedKey()}
            onSelect={setSelected}
            rowMenu={(m) => [
              { label: "Copy Message as JSON", onClick: () => copyMessages([m]) },
              { label: "Copy All Messages as JSON Lines", onClick: () => copyMessages(messages()) },
              ...(props.onSendCopy && canSendCopy(m) ? [{ label: "Send Copy…", onClick: () => props.onSendCopy?.(m) }] : []),
            ]}
          />
        }
        second={
          <Show when={selected()}>
            {(message) => <MessageDetail message={message()} hasRegistry={!!props.conn().kafka?.schemaRegistryUrl} />}
          </Show>
        }
      />
    </>
  );
}

function binaryLabel(text: string | null, binary: boolean): string {
  if (text === null) return "null";
  return binary ? `${text} (binary, hex)` : text;
}

// The Confluent format starts with a zero byte and the ID of a schema.
const mayHaveSchema = (hex: string | null) => hex?.startsWith("00 ") === true;

function MessageDetail(props: { message: KafkaMessage; hasRegistry: boolean }) {
  const fields = createMemo<[string, string][]>(() => [
    ["Time", formatTime(props.message.timestamp)],
    ["Key", binaryLabel(props.message.key, props.message.keyBinary)],
    ...(props.message.keySchema ? [["Key schema", props.message.keySchema] as [string, string]] : []),
    ...(props.message.valueSchema ? [["Value schema", props.message.valueSchema] as [string, string]] : []),
    ...props.message.headers.map((h): [string, string] => [`Header ${h.key}`, binaryLabel(h.value, h.binary)]),
  ]);
  const content = createMemo(() => {
    const { value, valueBinary } = props.message;
    if (value === null) return "No value (tombstone)";
    return (valueBinary ? null : prettyJson(value)) ?? value;
  });
  const binaryNote = () => {
    const { value, valueSchema } = props.message;
    const bytes = "The value is binary. These are its first bytes in hexadecimal.";
    if (valueSchema) return `${bytes} The app cannot decode it with its schema (${valueSchema}).`;
    if (props.hasRegistry || !mayHaveSchema(value)) return bytes;
    return `${bytes} If it is an Avro or Protobuf message, set the schema registry URL in the connection.`;
  };

  return (
    <div class="pane">
      <DetailHeader name={`Partition ${props.message.partition}, offset ${props.message.offset}`}>
        <Show when={props.message.value !== null && !props.message.valueBinary}>
          <button onClick={() => copyOrReport(props.message.value ?? "")}><Copy size={13} /> Copy value</button>
        </Show>
      </DetailHeader>
      <div class="kv-grid">
        <table>
          <tbody>
            <For each={fields()}>{([name, value]) => <tr><td class="k">{name}</td><td title={value}>{value}</td></tr>}</For>
          </tbody>
        </table>
      </div>
      <Show when={props.message.valueBinary}>
        <div class="console-note">{binaryNote()}</div>
      </Show>
      <Show when={props.message.truncated}>
        <div class="console-note">This message is too long. Only the start of it is shown.</div>
      </Show>
      <div class="console-text wrap"><div class="log-line">{content()}</div></div>
    </div>
  );
}

interface GroupsTabProps {
  conn: () => Connection;
  selected: string | null;
  onSelect: (groupId: string | null) => void;
  onShowTopic: (topic: string) => void;
  onShowMessages: (place: MessagePlace) => void;
}

function GroupsTab(props: GroupsTabProps) {
  const [filter, setFilter] = createSignal("");
  const groups = sparkQuery<KafkaGroupPage>(props.conn, "kafka.groups", () => connectionParams(props.conn()));
  const rows = createMemo(() => sortedGroups(groups.data()));
  const members = (groupId: string) => groups.data()?.groups.find((g) => g.groupId === groupId)?.members;

  async function deleteGroup(groupId: string) {
    const conn = props.conn();
    const address = serverAddress(conn);
    const server = connectionParams(conn);
    const params = { ...connExtras(conn), groupId };
    const confirmed = await confirmDialog({
      title: `Delete the group "${groupId}"?`,
      message: "Kafka deletes the committed offsets of the group. " +
        "Consumers with this group ID then start from their default position. You cannot undo this.",
      confirmLabel: "Delete group",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await runTask(`Deleting the group ${groupId}…`, () => callSidecar("kafka.group.delete", params, conn.id));
      reportSuccess(`Deleted the group ${groupId}`);
      // An edit of the connection can select a group with the same name on other servers.
      if (props.selected === groupId && serverAddress(props.conn()) === address) props.onSelect(null);
      // A new group with the same name must not show the offsets of the old one.
      queryClient.removeQueries({ queryKey: [conn.id, "kafka.group", { ...server, groupId }] });
    } catch (e) {
      reportError(e);
    }
    for (const method of ["kafka.group", "kafka.groups"]) {
      void queryClient.invalidateQueries({ queryKey: [conn.id, method] });
    }
  }

  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter groups" value={filter()} onChange={setFilter} />
      </div>
      <MissingGroupsNote page={groups.data()} />
      <SplitPane
        direction="horizontal"
        persistKey={`kafka-groups:${props.conn().id}`}
        defaultRatio={0.4}
        first={
          <DataTable
            tableKey={`kafka-groups:${props.conn().id}`}
            data={rows()}
            columns={GROUP_COLUMNS}
            rowKey={(g) => g.groupId}
            loading={groups.loading()}
            error={groups.error()}
            onRetry={groups.reload}
            emptyText="No consumer groups"
            filter={filter()}
            selectedKey={props.selected}
            onSelect={(g) => props.onSelect(g.groupId)}
            rowMenu={(g) => [{ label: "Delete Group…", danger: true, onClick: () => void deleteGroup(g.groupId) }]}
          />
        }
        second={
          <Show when={props.selected} keyed fallback={<Nothing>Select a consumer group to see its lag</Nothing>}>
            {(groupId) => (
              <GroupDetail conn={props.conn} groupId={groupId} members={members(groupId)}
                onDelete={() => void deleteGroup(groupId)} onShowTopic={props.onShowTopic}
                onShowMessages={props.onShowMessages} />
            )}
          </Show>
        }
      />
    </>
  );
}

function SchemasTab(props: { conn: () => Connection; selected: string | null; onSelect: (subject: string) => void }) {
  const [filter, setFilter] = createSignal("");
  const subjects = sparkQuery<string[]>(props.conn, "kafka.subjects", () => registryParams(props.conn()));
  const rows = createMemo(() => sortByName(subjects.data() ?? [], String));

  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter subjects" value={filter()} onChange={setFilter} />
      </div>
      <SplitPane
        direction="horizontal"
        persistKey={`kafka-schemas:${props.conn().id}`}
        defaultRatio={0.4}
        first={
          <DataTable
            tableKey={`kafka-schemas:${props.conn().id}`}
            data={rows()}
            columns={SUBJECT_COLUMNS}
            rowKey={(s) => s}
            loading={subjects.loading()}
            error={subjects.error()}
            onRetry={subjects.reload}
            emptyText="The registry has no schemas"
            filter={filter()}
            selectedKey={props.selected}
            onSelect={props.onSelect}
          />
        }
        second={
          <Show when={props.selected} keyed fallback={<Nothing>Select a subject to see its schema</Nothing>}>
            {(subject) => <SchemaDetail conn={props.conn} subject={subject} />}
          </Show>
        }
      />
    </>
  );
}

function SchemaDetail(props: { conn: () => Connection; subject: string }) {
  const [version, setVersion] = createSignal<number | null>(null);
  const detail = sparkQuery<KafkaSchema>(props.conn, "kafka.schema", () => ({
    ...registryParams(props.conn()), subject: props.subject, ...(version() === null ? {} : { version: version() }),
  }));
  return (
    <div class="pane">
      <div class="detail-header"><span class="app-name">{props.subject}</span></div>
      <Show when={detail.error()}>
        {(error) => <Nothing>{error()}<button onClick={detail.reload}>Retry</button></Nothing>}
      </Show>
      <Show when={detail.data()} fallback={<Show when={detail.loading()}><Nothing>Loading…</Nothing></Show>}>
        {(schema) => (
          <>
            <PaneHeader right={<button onClick={() => copyOrReport(schema().schema)}><Copy size={13} /> Copy schema</button>}>
              <select aria-label="Version" value={String(schema().version)} onChange={(e) => setVersion(Number(e.currentTarget.value))}>
                <For each={schema().versions}>{(v) => <option value={String(v)}>Version {v}</option>}</For>
              </select>
              <span class="pane-title">{schema().type}, ID {schema().id}</span>
            </PaneHeader>
            <Show when={schema().references.length > 0}>
              <div class="console-note">Uses {schema().references.join("; ")}</div>
            </Show>
            <div class="console-text wrap"><div class="log-line">{prettyJson(schema().schema) ?? schema().schema}</div></div>
          </>
        )}
      </Show>
    </div>
  );
}

function groupMetrics(group: KafkaGroupDetail, members: number | null | undefined): Metric[] {
  const lags = group.offsets.flatMap((o) => o.lag ?? []);
  const uncommitted = group.offsets.filter((o) => o.committed === null && o.end).length;
  return [
    { label: "State", value: statusLabel(group.state), tone: groupTone(group.state) },
    ...(members == null ? [] : [{ label: "Members", value: String(members) }]),
    { label: "Total lag", value: lags.length ? lags.reduce((sum, lag) => sum + lag, 0).toLocaleString() : "—" },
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

function GroupDetail(props: GroupDetailProps) {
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
