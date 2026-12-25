import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { copyOrReport } from "../../clipboard";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import SplitPane from "../../components/SplitPane";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { counted, parseDateTimeInput, showsUtc } from "../../format";
import { callSidecar } from "../../sidecar";
import MessageDetail from "./MessageDetail";
import type { KafkaMessage, KafkaMessagePage } from "./types";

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

function missingReason({ complete, leaderless = [] }: KafkaMessagePage): string {
  const reasons = complete ? [] : ["The time limit ended."];
  if (leaderless.length === 1) reasons.push(`Partition ${leaderless[0]} has no leader.`);
  if (leaderless.length > 1) reasons.push(`Partitions ${leaderless.join(", ")} have no leader.`);
  return reasons.join(" ");
}

const MESSAGE_COLUMNS: Col<KafkaMessage>[] = [
  { id: "partition", header: "Partition", kind: "number", accessor: (m) => m.partition, width: 80 },
  { id: "offset", header: "Offset", kind: "number", accessor: (m) => m.offset, width: 95 },
  { id: "timestamp", header: "Time", kind: "date", accessor: (m) => m.timestamp, width: 150 },
  { id: "key", header: "Key", accessor: (m) => m.key, maxChars: CELL_PREVIEW_CHARS, width: 110 },
  { id: "value", header: "Value", accessor: (m) => m.value, maxChars: CELL_PREVIEW_CHARS, width: 320 },
];

const messageKey = (m: KafkaMessage) => `${m.partition}:${m.offset}`;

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

export type LoadPartition = (partition: number, offset?: number) => void;

interface MessagesPaneProps {
  conn: () => Connection;
  topic: string;
  partitions: number[];
  visible: boolean;
  onReady: (loadPartition: LoadPartition) => void;
  onSendCopy?: (message: KafkaMessage) => void;
}

export default function MessagesPane(props: MessagesPaneProps) {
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
