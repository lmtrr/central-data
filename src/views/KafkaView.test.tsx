// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { headerActions } from "../breadcrumb";
import type { Connection } from "../connections/types";
import { dialogRequest, resolveDialog } from "../dialogs";
import { requestRefresh } from "../refresh";
import { fallbackMenu } from "../contextmenu";
import KafkaView from "./KafkaView";
import { clearMessages, messages as statusMessages } from "../status";
import { setState, setSetting } from "../store";
import { pendingAppSelection, requestAppSelection } from "../viewRequests";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));
const copyText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

const conn: Connection = {
  id: "k", name: "k", type: "kafka", authType: "basic", username: "app",
  kafka: { bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN" },
};

const message = (offset: number, value: string | null, extra = {}) => ({
  partition: 0, offset, timestamp: 1_700_000_000_000, key: `key-${offset}`, value, headers: [],
  keyBinary: false, valueBinary: false, truncated: false, ...extra,
});

const results: Record<string, unknown> = {
  "kafka.topics": [
    { name: "__consumer_offsets", partitions: 50, replication: 1, internal: true, underReplicated: 0 },
    { name: "orders", partitions: 2, replication: 3, internal: false, underReplicated: 1 },
    { name: "payments", partitions: 1, replication: 3, internal: false, underReplicated: 0 },
  ],
  "kafka.topic": {
    partitions: [
      { partition: 0, leader: 1, replicas: [1, 2], isr: [1], beginOffset: 5, endOffset: 42 },
      { partition: 1, leader: null, replicas: [2], isr: [], beginOffset: null, endOffset: null },
    ],
    configs: [{ name: "cleanup.policy", value: "compact", ofTopic: true }],
  },
  "kafka.groups": { groups: [{ groupId: "billing", state: "Stable", members: 2, lag: 7 }], complete: true },
  "kafka.group": {
    state: "Stable", coordinator: "broker:9093",
    offsets: [{ topic: "orders", partition: 1, committed: 10, end: 17, lag: 7, clientId: "client-a" }],
  },
  "kafka.messages": { messages: [message(41, '{"id":12345678901234567890,"tags":[]}'), message(40, null)], complete: true },
};
const callsOf = (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params);

let overrides: Record<string, unknown>;
beforeEach(() => {
  overrides = {};
  call.mockImplementation(async (method: string) => {
    const result = overrides[method] ?? results[method];
    if (result instanceof Error) throw result;
    return result;
  });
});
afterEach(() => { cleanup(); clearMessages(); queryClient.clear(); call.mockReset(); copyText.mockClear(); });

const mount = (kafka = conn.kafka) => render(() => <KafkaView conn={{ ...conn, kafka }} tabKey="conn:k" />);

async function openTopic(tab: string) {
  const view = mount();
  fireEvent.click(await screen.findByText("orders"));
  fireEvent.click(await screen.findByText(tab, { selector: ".subtab-label" }));
  return view;
}

async function openMessages() {
  const view = await openTopic("Messages");
  await screen.findByText("Partition 1");
  return view;
}

it("hides internal topics until the user shows them, and filters by name", async () => {
  mount();
  await screen.findByText("orders");
  expect(screen.queryByText("__consumer_offsets")).toBeNull();
  fireEvent.click(screen.getByLabelText("Show internal topics"));
  expect(screen.getByText("__consumer_offsets")).toBeTruthy();
  fireEvent.input(screen.getByPlaceholderText("Filter topics"), { target: { value: "pay" } });
  expect(screen.queryByText("orders")).toBeNull();
  expect(screen.getByText("payments")).toBeTruthy();
});

it("shows a connection error after one try", async () => {
  overrides["kafka.topics"] = new Error("Kafka did not answer");
  mount();
  await screen.findByText(/Kafka did not answer/);
  expect(callsOf("kafka.topics")).toHaveLength(1);
});

it("shows the partitions and the config of the selected topic", async () => {
  await openTopic("Partitions");
  expect(await screen.findByText("42")).toBeTruthy();
  expect(callsOf("kafka.topic")[0]).toMatchObject({
    topic: "orders", bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN", username: "app",
  });
  fireEvent.click(screen.getByText("Config"));
  expect(screen.getByText("cleanup.policy")).toBeTruthy();
});

it("shows why the config is not available", async () => {
  overrides["kafka.topic"] = { partitions: [], configs: [], configError: "Topic authorization failed." };
  await openTopic("Config");
  expect(await screen.findByText(/Topic authorization failed/)).toBeTruthy();
});

it("shows the consumer groups of the selected topic", async () => {
  await openTopic("Consumers");
  expect(await screen.findByText("billing")).toBeTruthy();
  expect(callsOf("kafka.groups")).toEqual([expect.objectContaining({ topic: "orders" })]);
});

it("loads messages only when the user clicks Load, also after a refresh", async () => {
  await openMessages();
  requestRefresh("conn:k");
  await waitFor(() => expect(callsOf("kafka.topic")).toHaveLength(2));
  expect(callsOf("kafka.messages")).toHaveLength(0);
  fireEvent.click(screen.getByText("Load"));
  expect(await screen.findByText("key-41")).toBeTruthy();
  expect(callsOf("kafka.messages")).toEqual([{
    username: "app", bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN",
    topic: "orders", from: "latest", limit: 50,
  }]);
});

it("keeps the topic and its messages when the user looks at the consumer groups", async () => {
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  await screen.findByText("key-41");
  fireEvent.click(screen.getByText("Consumer groups", { selector: ".subtab-label" }));
  await screen.findByText("billing");
  fireEvent.click(screen.getByText("Topics", { selector: ".subtab-label" }));
  screen.getByText("key-41");
  expect(callsOf("kafka.messages")).toHaveLength(1);
});

it("sends the selected partition, start offset and limit", async () => {
  await openMessages();
  fireEvent.change(screen.getByLabelText("Partition"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "offset" } });
  fireEvent.input(screen.getByLabelText("Offset"), { target: { value: "" } });
  expect((screen.getByText("Load") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.input(screen.getByLabelText("Offset"), { target: { value: "12" } });
  fireEvent.change(screen.getByLabelText("Limit"), { target: { value: "200" } });
  fireEvent.click(screen.getByText("Load"));
  await waitFor(() => expect(callsOf("kafka.messages")).toEqual([
    expect.objectContaining({ partition: 1, from: "offset", offset: 12, limit: 200 }),
  ]));
});

it.each([
  [{ complete: true, leaderless: [2] }, "Some messages are missing. Partition 2 has no leader."],
  [{ complete: true, leaderless: [0, 2] }, "Some messages are missing. Partitions 0, 2 have no leader."],
  [{ complete: false, leaderless: [] }, "Some messages are missing. The time limit ended."],
  [{ complete: false, leaderless: [2] }, "Some messages are missing. The time limit ended. Partition 2 has no leader."],
])("tells why messages are missing: %j", async (state, text) => {
  overrides["kafka.messages"] = { messages: [message(3, "v")], scanned: 1, ...state };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  expect(await screen.findByText(text)).toBeTruthy();
});

it("sends the start time and the search text, and tells how many messages it read", async () => {
  overrides["kafka.messages"] = { messages: [], complete: false, scanned: 12000 };
  await openMessages();
  fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "time" } });
  expect((screen.getByText("Load") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.input(screen.getByLabelText("Start time"), { target: { value: "2026-12-22T10:00:00" } });
  fireEvent.input(screen.getByLabelText("Contains"), { target: { value: " A-7 " } });
  fireEvent.click(screen.getByText("Load"));
  await screen.findByText("No message has this text");
  expect(callsOf("kafka.messages")).toEqual([
    expect.objectContaining({ from: "time", time: new Date(2026, 11, 22, 10).getTime(), contains: "A-7" }),
  ]);
  expect(screen.getByText(new RegExp(`^Read ${(12000).toLocaleString()} messages to find "A-7"\\. The search is not complete`))).toBeTruthy();
});

it("lets the user correct a slow search and load again, and ignores the old answer", async () => {
  const answers = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  await openMessages();
  call.mockImplementation((method: string, params: { contains?: string }) =>
    method === "kafka.messages" ? answers[params.contains === "paid" ? 1 : 0].promise : Promise.resolve(results[method]));
  const search = (text: string) => fireEvent.input(screen.getByLabelText("Contains"), { target: { value: text } });
  search("piad");
  fireEvent.click(screen.getByText("Load"));
  expect(screen.getByText<HTMLButtonElement>("Loading…", { selector: "button" }).disabled).toBe(true);
  search("paid");
  fireEvent.click(screen.getByText("Load"));
  answers[1].resolve({ messages: [message(7, "paid")], complete: true, scanned: 1 });
  await screen.findByText("key-7");
  answers[0].resolve({ messages: [message(8, "piad")], complete: true, scanned: 1 });
  await Promise.resolve();
  expect(screen.queryByText("key-8")).toBeNull();
});

it("formats a JSON value and does not change its large numbers", async () => {
  const { container } = await openMessages();
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(await screen.findByText("key-41"));
  expect(container.querySelector(".console-text")?.textContent)
    .toBe('{\n  "id": 12345678901234567890,\n  "tags": []\n}');
});

it("copies the exact value of the open message, and has no copy button without a text", async () => {
  overrides["kafka.messages"] = {
    messages: [message(41, '{"id":1}'), message(40, null), message(39, "00 01", { valueBinary: true })], complete: true,
  };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(await screen.findByText("key-41"));
  fireEvent.click(screen.getByText("Copy value"));
  expect(copyText).toHaveBeenCalledWith('{"id":1}');
  for (const key of ["key-40", "key-39"]) {
    fireEvent.click(screen.getByText(key));
    expect(screen.queryByText("Copy value")).toBeNull();
  }
});

it("opens the content of a message only after a selection, and closes it again", async () => {
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  const key = await screen.findByText("key-41");
  expect(screen.queryByTitle("Close details")).toBeNull();
  fireEvent.click(key);
  expect(screen.getByText("Partition 0, offset 41")).toBeTruthy();
  fireEvent.click(screen.getByTitle("Close details"));
  expect(screen.queryByText("Partition 0, offset 41")).toBeNull();
});

it("shows deeply nested JSON as it is, because its indentation can fill the memory", async () => {
  const value = "[".repeat(3000) + "]".repeat(3000);
  overrides["kafka.messages"] = { messages: [message(41, value)], complete: true };
  const { container } = await openMessages();
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(await screen.findByText("key-41"));
  expect(container.querySelector(".console-text")?.textContent).toBe(value);
});

it("warns when a broker did not list its consumer groups", async () => {
  overrides["kafka.groups"] = { groups: [], complete: false };
  await openTopic("Consumers");
  expect(await screen.findByText(/Some consumer groups are missing/)).toBeTruthy();
});

it("tells the user about tombstones, binary values, cut values and missing messages", async () => {
  overrides["kafka.messages"] = {
    messages: [message(3, null), message(2, "00 ff", { valueBinary: true, truncated: true })], complete: false,
  };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(await screen.findByText("key-3"));
  expect(screen.getByText("No value (tombstone)")).toBeTruthy();
  fireEvent.click(screen.getByText("key-2"));
  expect(screen.getByText(/The value is binary/)).toBeTruthy();
  expect(screen.getByText(/This message is too long/)).toBeTruthy();
  expect(screen.getByText(/Some messages are missing/)).toBeTruthy();
});

it("shows the schema of a decoded message and how to decode a binary one", async () => {
  overrides["kafka.messages"] = {
    messages: [
      message(3, '{"city":"Hue"}', { valueSchema: "Avro, ID 5" }),
      message(2, "00 00 00 00 06 08", { valueBinary: true, valueSchema: "Protobuf, ID 6" }),
      message(1, "00 00 00 00 07 08", { valueBinary: true }),
    ],
    complete: true, registryError: "Cannot connect",
  };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(await screen.findByText("key-3"));
  expect(screen.getByText("Avro, ID 5")).toBeTruthy();
  expect(screen.getByText(/The schema registry failed.*Cannot connect/)).toBeTruthy();
  fireEvent.click(screen.getByText("key-2"));
  expect(screen.getByText(/cannot decode it with its schema \(Protobuf, ID 6\)/)).toBeTruthy();
  fireEvent.click(screen.getByText("key-1"));
  expect(screen.getByText(/set the schema registry URL/)).toBeTruthy();
});

it("shows the schemas only with a registry, and reads the version that the user selects", async () => {
  mount();
  await screen.findByText("orders");
  expect(screen.queryByText("Schemas")).toBeNull();
  cleanup();

  overrides["kafka.subjects"] = ["orders-value"];
  overrides["kafka.schema"] = {
    id: 7, version: 2, versions: [2, 1], type: "Avro", schema: '{"type":"string"}', references: ["money, version 1"],
  };
  mount({ ...conn.kafka!, schemaRegistryUrl: "http://registry:8081" });
  fireEvent.click(screen.getByText("Schemas"));
  fireEvent.click(await screen.findByText("orders-value"));
  expect(await screen.findByText("Avro, ID 7")).toBeTruthy();
  expect(screen.getByText("Uses money, version 1")).toBeTruthy();
  fireEvent.click(screen.getByText("Copy schema"));
  expect(copyText).toHaveBeenCalledWith('{"type":"string"}');
  expect(callsOf("kafka.schema")[0]).not.toHaveProperty("version");
  fireEvent.change(screen.getByLabelText("Version"), { target: { value: "1" } });
  await waitFor(() => expect(callsOf("kafka.schema").at(-1)).toMatchObject({ subject: "orders-value", version: 1 }));
});

it("keeps the selected schema when the user changes the tab", async () => {
  overrides["kafka.subjects"] = ["orders-value"];
  overrides["kafka.schema"] = { id: 7, version: 1, versions: [1], type: "Avro", schema: '{"type":"string"}', references: [] };
  mount({ ...conn.kafka!, schemaRegistryUrl: "http://registry:8081" });
  fireEvent.click(screen.getByText("Schemas"));
  fireEvent.click(await screen.findByText("orders-value"));
  await screen.findByText("Avro, ID 7");
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(screen.getByText("Schemas"));
  expect(await screen.findByText("Avro, ID 7")).toBeTruthy();
});

it("shows the lag of each partition of a consumer group", async () => {
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  expect(await screen.findByText("client-a")).toBeTruthy();
  expect(callsOf("kafka.group")).toEqual([expect.objectContaining({ groupId: "billing" })]);
});

it("opens the topic of a partition in a consumer group, with a double-click or from the menu", async () => {
  const { container } = mount();
  const openName = () => container.querySelector(".detail-header .app-name")?.textContent;
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  fireEvent.dblClick(await screen.findByText("client-a"));
  expect(openName()).toBe("orders");
  expect(screen.queryByText("client-a")).toBeNull();
  fireEvent.click(screen.getByText("Consumer groups"));
  menuItem(await screen.findByText("client-a"), "Open Topic")!.onClick!();
  expect(screen.queryByText("client-a")).toBeNull();
});

const groupSummary = () => [...document.querySelectorAll(".metric")]
  .map((m) => `${m.querySelector(".label")!.textContent}: ${m.querySelector(".value")!.textContent}`);

it("shows the state, the members, the known lag and the coordinator of a consumer group", async () => {
  const offset = { topic: "orders", partition: 0, committed: 1, end: 8, clientId: null };
  overrides["kafka.group"] = {
    state: "PreparingRebalance", coordinator: "broker:9093",
    offsets: [{ ...offset, lag: 7 }, { ...offset, partition: 1, lag: null }, { ...offset, partition: 2, lag: 5 }],
  };
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  await waitFor(() => expect(groupSummary()).toEqual(["State: Preparing rebalance", "Members: 2", "Total lag: 12", "Unknown lag: 1 partition", "Coordinator: broker:9093"]));
});

it("shows no total lag when no lag of the group is known", async () => {
  overrides["kafka.group"] = { state: "Empty", coordinator: null, offsets: [groupOffset("orders", 0, null)] };
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  await waitFor(() => expect(groupSummary()).toContain("Total lag: —"));
});

it("tells how many partitions with messages are not in the total lag", async () => {
  const waiting = { ...groupOffset("orders", 0, null), end: 4, lag: null };
  overrides["kafka.group"] = {
    state: "Stable", coordinator: null,
    offsets: [waiting, { ...waiting, partition: 1, end: 0 }, { ...groupOffset("orders", 2, 1), end: 1, lag: 0 }],
  };
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  await waitFor(() => expect(groupSummary()).toEqual(expect.arrayContaining(["Total lag: 0", "No committed offset: 1 partition"])));
});

it("shows the state of each consumer group with its tone", async () => {
  const tones = { Stable: "success", Empty: "neutral", PreparingRebalance: "running", CompletingRebalance: "running", Dead: "error" };
  overrides["kafka.groups"] = {
    groups: Object.keys(tones).map((state) => ({ groupId: state, state, members: 0, lag: null })), complete: true,
  };
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  await waitFor(() => expect(document.querySelector("tr[data-row=Dead]")).not.toBeNull());
  for (const [state, tone] of Object.entries(tones)) {
    expect(document.querySelector(`tr[data-row=${state}] .status-icon`)!.classList, state).toContain(tone);
  }
});

function menuItem(cell: HTMLElement, label: string) {
  fireEvent.contextMenu(cell);
  return fallbackMenu()!.items.find((item) => item.label === label);
}

async function copyFromMenu(cell: HTMLElement, label: string) {
  menuItem(cell, label)!.onClick!();
  return copyText.mock.lastCall![0];
}

it("shows the start of a long value in the table and copies the complete value", async () => {
  const long = "x".repeat(5000);
  overrides["kafka.messages"] = { messages: [message(41, long)], complete: true };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  const cell = await screen.findByText("x".repeat(200));
  expect(await copyFromMenu(cell, 'Copy "Value"')).toBe(long);
});

it("copies messages as JSON Lines", async () => {
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  const cell = await screen.findByText("key-41");
  const { messages } = results["kafka.messages"] as { messages: object[] };
  expect(JSON.parse(await copyFromMenu(cell, "Copy Message as JSON"))).toEqual(messages[0]);
  const lines = (await copyFromMenu(cell, "Copy All Messages as JSON Lines")).split("\n");
  expect(lines.map((line) => JSON.parse(line))).toEqual(messages);
});

const fill = (label: string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });
const dialogButton = (label: string) => screen.getByText<HTMLButtonElement>(label, { selector: ".modal-footer button" });

async function openSendDialog(kafka = conn.kafka) {
  mount(kafka);
  fireEvent.click(await screen.findByText("orders"));
  await screen.findByText("42");
  fireEvent.click(screen.getByText("Send message…"));
}

it("sends a message with a partition, a key and headers, and reads the topic again but not its messages", async () => {
  overrides["kafka.produce"] = { partition: 1, offset: 42 };
  await openSendDialog();
  fireEvent.change(screen.getByLabelText("Partition", { selector: ".modal select" }), { target: { value: "1" } });
  fill("Key", "k1");
  fill("Value", "hello");
  fireEvent.click(screen.getByText("Add header"));
  fill("Header key", "source");
  fill("Header value", "test");
  fireEvent.click(dialogButton("Send"));
  expect(dialogButton("Sending…").disabled).toBe(true);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.produce")).toEqual([{
    username: "app", bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN",
    topic: "orders", partition: 1, key: "k1", value: "hello", headers: [{ key: "source", value: "test" }],
  }]);
  expect(call.mock.calls.find(([method]) => method === "kafka.produce")![2]).toBe("k");
  expect(statusMessages()).toMatchObject([{ kind: "success", text: "Sent a message to partition 1 at offset 42" }]);
  await waitFor(() => expect(callsOf("kafka.topic")).toHaveLength(2));
  expect(callsOf("kafka.messages")).toHaveLength(0);
});

it("sends no key and no partition by default, and tells an empty value from a tombstone", async () => {
  overrides["kafka.produce"] = { partition: 0, offset: 1 };
  await openSendDialog();
  fireEvent.click(dialogButton("Send"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByText("Send message…"));
  fireEvent.click(screen.getByLabelText("No value (tombstone)"));
  fireEvent.click(dialogButton("Send"));
  await waitFor(() => expect(callsOf("kafka.produce").map((p) => p.value)).toEqual(["", null]));
  expect(callsOf("kafka.produce")[0]).not.toHaveProperty("key");
  expect(callsOf("kafka.produce")[0]).not.toHaveProperty("partition");
});

it("keeps the send dialog and its content after an error", async () => {
  overrides["kafka.produce"] = new Error("The message is too large.");
  await openSendDialog();
  fill("Value", "hello");
  fireEvent.click(dialogButton("Send"));
  expect((await screen.findByRole("alert")).textContent).toContain("The message is too large.");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Value").value).toBe("hello");
  expect(dialogButton("Send").disabled).toBe(false);
});

it.each<[string, () => void]>([
  ["the partition", () => fireEvent.change(screen.getByLabelText("Partition", { selector: ".modal select" }), { target: { value: "1" } })],
  ["the tombstone choice", () => fireEvent.click(screen.getByLabelText("No value (tombstone)"))],
])("asks before it closes the send dialog after a change of %s", async (_, change) => {
  await openSendDialog();
  change();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(dialogRequest()).toMatchObject({ title: "Discard your changes?" });
  resolveDialog(null);
});

it("tells that a message is not encoded only when the connection has a registry", async () => {
  await openSendDialog();
  expect(screen.queryByText(/does not encode the message/)).toBeNull();
  cleanup();
  await openSendDialog({ ...conn.kafka!, schemaRegistryUrl: "http://registry:8081" });
  expect(screen.getByText(/does not encode the message/)).toBeTruthy();
});

it("does not offer to send a message to an internal topic", async () => {
  mount();
  await screen.findByText("orders");
  fireEvent.click(screen.getByLabelText("Show internal topics"));
  fireEvent.click(screen.getByText("__consumer_offsets"));
  await screen.findByText("42");
  expect(screen.queryByText("Send message…")).toBeNull();
});

const groupOffset = (topic: string, partition: number, committed: number | null) =>
  ({ topic, partition, committed, end: 17, lag: null, clientId: null });

async function openGroup() {
  mount();
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  await screen.findByText("broker:9093");
  return screen.getByText<HTMLButtonElement>("Reset offsets…");
}

const emptyGroup = {
  state: "Empty", coordinator: "broker:9093",
  offsets: [groupOffset("orders", 0, 3), groupOffset("orders", 1, 4), groupOffset("payments", 0, 5), groupOffset("clicks", 0, null)],
};

it("does not offer a reset while the group has consumers, and tells why", async () => {
  const button = await openGroup();
  expect(button.disabled).toBe(true);
  expect(screen.getByTitle(/Stop the consumers of this group/)).toBeTruthy();
});

it("resets the offsets of a topic to a time and reads the group and the group list again", async () => {
  overrides["kafka.group"] = emptyGroup;
  overrides["kafka.group.resetOffsets"] = { offsets: [{ partition: 0, offset: 1 }] };
  fireEvent.click(await openGroup());
  const topics = screen.getByLabelText<HTMLSelectElement>("Topic");
  expect([...topics.options].map((o) => o.value)).toEqual(["orders", "payments"]);
  fireEvent.change(topics, { target: { value: "payments" } });
  fireEvent.change(screen.getByLabelText("Position"), { target: { value: "time" } });
  expect(dialogButton("Reset").disabled).toBe(true);
  fireEvent.input(document.querySelector("input[type=datetime-local]")!, { target: { value: "2026-12-22T10:00:00" } });
  fireEvent.click(dialogButton("Reset"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.group.resetOffsets")).toEqual([{
    username: "app", bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN",
    groupId: "billing", topic: "payments", to: "time", time: new Date(2026, 11, 22, 10).getTime(),
  }]);
  expect(statusMessages()).toMatchObject([{ kind: "success" }]);
  await waitFor(() => expect(callsOf("kafka.group")).toHaveLength(2));
  await waitFor(() => expect(callsOf("kafka.groups")).toHaveLength(2));
});

it("moves a group to an offset of one partition, for example to skip a message", async () => {
  overrides["kafka.group"] = emptyGroup;
  overrides["kafka.group.resetOffsets"] = { offsets: [{ partition: 1, offset: 5 }] };
  await openGroup();
  menuItem(screen.getByText("4"), "Reset Offset…")!.onClick!();
  expect(screen.getByLabelText<HTMLInputElement>("Offset").value).toBe("4");
  fill("Offset", "");
  expect(dialogButton("Reset").disabled).toBe(true);
  fill("Offset", "5");
  fireEvent.click(dialogButton("Reset"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.group.resetOffsets")).toEqual([{
    ...connectionParams, groupId: "billing", topic: "orders", partition: 1, to: "offset", offset: 5,
  }]);
});

it("keeps the reset dialog open after an error", async () => {
  overrides["kafka.group"] = emptyGroup;
  overrides["kafka.group.resetOffsets"] = new Error("The group billing is active");
  fireEvent.click(await openGroup());
  fireEvent.click(dialogButton("Reset"));
  expect((await screen.findByRole("alert")).textContent).toContain("The group billing is active");
  expect(dialogButton("Reset").disabled).toBe(false);
});

const connectionParams = { username: "app", bootstrapServers: "broker:9093", tls: true, saslMechanism: "PLAIN" };
const topicCell = (name: string) => screen.findByText(name, { selector: "td" });
const topicRow = (name: string, internal = false) => ({ name, partitions: 1, replication: 1, internal, underReplicated: 0 });

async function openTopicDialog() {
  mount();
  await topicCell("orders");
  fireEvent.click(screen.getByText("New topic…"));
}

it("creates a topic with settings, reads the list again and selects the topic", async () => {
  overrides["kafka.topic.create"] = {};
  await openTopicDialog();
  expect(document.activeElement).toBe(screen.getByLabelText("Name"));
  expect(dialogButton("Create").disabled).toBe(true);
  fireEvent.input(screen.getByPlaceholderText("Filter topics"), { target: { value: "pay" } });
  fill("Name", "clicks");
  fill("Partitions", "6");
  fill("Replication", "2");
  fireEvent.click(screen.getByText("Add setting"));
  fill("Setting name", "retention.ms");
  fill("Setting value", "1000");
  overrides["kafka.topics"] = [topicRow("clicks"), topicRow("orders")];
  fireEvent.click(dialogButton("Create"));
  expect(dialogButton("Creating…").disabled).toBe(true);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.create")).toEqual([
    { ...connectionParams, topic: "clicks", partitions: 6, replication: 2, configs: { "retention.ms": "1000" } },
  ]);
  expect(statusMessages()).toMatchObject([{ kind: "success", text: "Created the topic clicks" }]);
  expect((await topicCell("clicks")).closest("tr")!.getAttribute("aria-selected")).toBe("true");
  expect(callsOf("kafka.topic").at(-1)).toMatchObject({ topic: "clicks" });
});

it("leaves the partitions and the replication of a new topic to the broker by default", async () => {
  overrides["kafka.topic.create"] = {};
  await openTopicDialog();
  fill("Name", "clicks");
  fireEvent.click(dialogButton("Create"));
  await waitFor(() => expect(callsOf("kafka.topic.create")).toEqual([{ ...connectionParams, topic: "clicks", configs: {} }]));
});

it("refuses two settings with the same name, because Kafka keeps only one value", async () => {
  overrides["kafka.topic.create"] = {};
  await openTopicDialog();
  fill("Name", "clicks");
  for (const [row, name] of ["retention.ms", "retention.ms "].entries()) {
    fireEvent.click(screen.getByText("Add setting"));
    fireEvent.input(screen.getAllByLabelText("Setting name")[row], { target: { value: name } });
    fireEvent.input(screen.getAllByLabelText("Setting value")[row], { target: { value: String(row) } });
  }
  fireEvent.click(dialogButton("Create"));
  expect((await screen.findByRole("alert")).textContent).toBe("The setting retention.ms is in the list two times.");
  expect(callsOf("kafka.topic.create")).toEqual([]);
});

it("keeps the topic dialog and its content after an error", async () => {
  overrides["kafka.topic.create"] = new Error("The topic orders already exists.");
  await openTopicDialog();
  fill("Name", "orders");
  fireEvent.click(dialogButton("Create"));
  expect((await screen.findByRole("alert")).textContent).toContain("The topic orders already exists.");
  expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("orders");
  expect(dialogButton("Create").disabled).toBe(false);
});

it("deletes a topic only after a confirmation, clears its selection and reads the list again", async () => {
  overrides["kafka.topic.delete"] = {};
  mount();
  menuItem(await topicCell("orders"), "Delete Topic…")!.onClick!();
  expect(dialogRequest()).toMatchObject({ danger: true, message: expect.stringContaining("all its messages") });
  resolveDialog(null);
  await Promise.resolve();
  expect(callsOf("kafka.topic.delete")).toHaveLength(0);

  menuItem(await topicCell("orders"), "Delete Topic…")!.onClick!();
  overrides["kafka.topics"] = [topicRow("payments")];
  resolveDialog(true);
  await screen.findByText("Select a topic to see its details");
  expect(callsOf("kafka.topic.delete")).toEqual([{ ...connectionParams, topic: "orders" }]);
  await waitFor(() => expect(screen.queryByText("orders")).toBeNull());
  await waitFor(() => expect(callsOf("kafka.topics")).toHaveLength(2));
});

it("keeps the topic and reads the list again when Kafka does not delete it", async () => {
  overrides["kafka.topic.delete"] = new Error("Kafka does not let this user delete the topic orders");
  mount();
  menuItem(await topicCell("orders"), "Delete Topic…")!.onClick!();
  resolveDialog(true);
  await waitFor(() => expect(statusMessages()).toMatchObject([{ kind: "error", text: expect.stringContaining("delete the topic orders") }]));
  await waitFor(() => expect(callsOf("kafka.topics")).toHaveLength(2));
  expect((await topicCell("orders")).closest("tr")!.getAttribute("aria-selected")).toBe("true");
});

it("does not offer to delete an internal topic", async () => {
  mount();
  await topicCell("orders");
  fireEvent.click(screen.getByLabelText("Show internal topics"));
  expect(menuItem(screen.getByText("__consumer_offsets"), "Delete Topic…")).toBeUndefined();
});

it("adds partitions to a topic, tells the effect, and reads the topic again", async () => {
  overrides["kafka.topic.addPartitions"] = {};
  await openTopic("Partitions");
  await screen.findByText("42");
  menuItem(await topicCell("orders"), "Add Partitions…")!.onClick!();
  expect(screen.getByRole("dialog").textContent).toMatch(/same key can go to a different partition.*cannot remove partitions/);
  for (const invalid of ["", "2", "2.5", "10001"]) {
    fill("New total", invalid);
    expect(dialogButton("Add partitions").disabled).toBe(true);
  }
  fill("New total", "6");
  fireEvent.click(dialogButton("Add partitions"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.addPartitions")).toEqual([{ ...connectionParams, topic: "orders", partitions: 6 }]);
  expect(statusMessages()).toMatchObject([{ kind: "success", text: "The topic orders has 6 partitions now" }]);
  await waitFor(() => expect(callsOf("kafka.topics")).toHaveLength(2));
  await waitFor(() => expect(callsOf("kafka.topic")).toHaveLength(2));
});

it("keeps the partitions dialog open after an error", async () => {
  overrides["kafka.topic.addPartitions"] = new Error("Kafka does not let this user add partitions");
  mount();
  menuItem(await topicCell("orders"), "Add Partitions…")!.onClick!();
  fill("New total", "3");
  fireEvent.click(dialogButton("Add partitions"));
  expect((await screen.findByRole("alert")).textContent).toContain("does not let this user add partitions");
  expect(dialogButton("Add partitions").disabled).toBe(false);
});

const settingCell = (name = "cleanup.policy") => screen.findByText(name, { selector: "td" });

it("adds a topic setting and reads the config again", async () => {
  overrides["kafka.topic.setConfig"] = {};
  await openTopic("Config");
  await settingCell();
  fireEvent.click(screen.getByText("Add setting…"));
  expect(dialogButton("Save").disabled).toBe(true);
  fill("Name", " retention.ms ");
  fill("Value", "1000");
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.setConfig")).toEqual([
    { ...connectionParams, topic: "orders", name: "retention.ms", value: "1000" },
  ]);
  await waitFor(() => expect(callsOf("kafka.topic")).toHaveLength(2));
});

it.each<[string, (cell: HTMLElement) => void]>([
  ["a double-click", (cell) => fireEvent.dblClick(cell)],
  ["the menu", (cell) => menuItem(cell, "Edit…")!.onClick!()],
])("edits a topic setting with %s, and keeps the dialog open when Kafka refuses the value", async (_action, edit) => {
  overrides["kafka.topic.setConfig"] = new Error("Invalid value x");
  await openTopic("Config");
  edit(await settingCell());
  expect(screen.getByLabelText<HTMLInputElement>("Name").readOnly).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>("Value").value).toBe("compact");
  fill("Value", "x");
  fireEvent.click(dialogButton("Save"));
  expect((await screen.findByRole("alert")).textContent).toContain("Invalid value x");
  expect(callsOf("kafka.topic.setConfig")).toEqual([
    { ...connectionParams, topic: "orders", name: "cleanup.policy", value: "x" },
  ]);
  expect(screen.getByLabelText<HTMLInputElement>("Value").value).toBe("x");
  expect(dialogButton("Save").disabled).toBe(false);
});

it("does not put the placeholder of a sensitive value in the field", async () => {
  overrides["kafka.topic"] = { partitions: [], configs: [{ name: "secret.setting", value: "[hidden]", ofTopic: true }] };
  await openTopic("Config");
  fireEvent.dblClick(await settingCell("secret.setting"));
  expect(screen.getByLabelText<HTMLInputElement>("Value").value).toBe("");
  expect(dialogButton("Save").disabled).toBe(true);
});

it("resets a topic setting only after a confirmation, and reads the config again", async () => {
  overrides["kafka.topic.setConfig"] = {};
  await openTopic("Config");
  menuItem(await settingCell(), "Reset to Default…")!.onClick!();
  resolveDialog(null);
  await Promise.resolve();
  expect(callsOf("kafka.topic.setConfig")).toHaveLength(0);

  menuItem(await settingCell(), "Reset to Default…")!.onClick!();
  resolveDialog(true);
  await waitFor(() => expect(callsOf("kafka.topic.setConfig")).toEqual([
    { ...connectionParams, topic: "orders", name: "cleanup.policy" },
  ]));
  await waitFor(() => expect(callsOf("kafka.topic")).toHaveLength(2));
});

it("does not offer to reset a setting that comes from the broker", async () => {
  overrides["kafka.topic"] = { partitions: [], configs: [{ name: "max.message.bytes", value: "9", ofTopic: false }] };
  await openTopic("Config");
  const cell = await settingCell("max.message.bytes");
  expect(cell.closest("tr")!.textContent).toContain("Broker");
  expect(menuItem(cell, "Edit…")).toBeDefined();
  expect(menuItem(cell, "Reset to Default…")).toBeUndefined();
});

it("does not offer to change an internal topic", async () => {
  mount();
  await topicCell("orders");
  fireEvent.click(screen.getByLabelText("Show internal topics"));
  const cell = screen.getByText("__consumer_offsets");
  expect(menuItem(cell, "Add Partitions…")).toBeUndefined();
  fireEvent.click(cell);
  fireEvent.click(await screen.findByText("Config", { selector: ".subtab-label" }));
  const setting = await settingCell();
  expect(screen.queryByText("Add setting…")).toBeNull();
  expect(menuItem(setting, "Edit…")).toBeUndefined();
  expect(menuItem(setting, "Reset to Default…")).toBeUndefined();
  fireEvent.dblClick(setting);
  expect(screen.queryByRole("dialog")).toBeNull();
});

const groupCell = () => screen.findByText("billing", { selector: "td" });
const GROUP_HINT = "Select a consumer group to see its lag";

it.each<[string, () => Promise<void>]>([
  ["the menu", async () => { menuItem(await groupCell(), "Delete Group…")!.onClick!(); }],
  ["the header", async () => { fireEvent.click(screen.getByText("Delete group…")); }],
])("deletes a group with %s after a confirmation, clears its selection and reads the list again", async (_place, remove) => {
  overrides["kafka.group"] = emptyGroup;
  overrides["kafka.group.delete"] = {};
  await openGroup();
  await remove();
  expect(dialogRequest()).toMatchObject({ danger: true, message: expect.stringMatching(/committed offsets.*default position/) });
  resolveDialog(null);
  await Promise.resolve();
  expect(callsOf("kafka.group.delete")).toHaveLength(0);

  await remove();
  overrides["kafka.groups"] = { groups: [], complete: true };
  resolveDialog(true);
  await screen.findByText(GROUP_HINT);
  expect(callsOf("kafka.group.delete")).toEqual([{ ...connectionParams, groupId: "billing" }]);
  await screen.findByText("No consumer groups");
});

it("keeps the group selected and reads it again when Kafka does not delete it", async () => {
  overrides["kafka.group.delete"] = new Error("The group billing is active");
  await openGroup();
  fireEvent.click(screen.getByText("Delete group…"));
  resolveDialog(true);
  await waitFor(() => expect(statusMessages()).toMatchObject([{ kind: "error", text: expect.stringContaining("billing is active") }]));
  await waitFor(() => expect(callsOf("kafka.group")).toHaveLength(2));
  await waitFor(() => expect(callsOf("kafka.groups")).toHaveLength(2));
  expect((await groupCell()).closest("tr")!.getAttribute("aria-selected")).toBe("true");
});

it("keeps the selection on the new servers when a group of the old servers is deleted late", async () => {
  const deletion = Promise.withResolvers<unknown>();
  overrides["kafka.group.delete"] = deletion.promise;
  const [edited, setEdited] = createStore<Connection>({ ...conn });
  render(() => <KafkaView conn={edited} tabKey="conn:k" />);
  fireEvent.click(screen.getByText("Consumer groups"));
  fireEvent.click(await groupCell());
  fireEvent.click(await screen.findByText("Delete group…"));
  resolveDialog(true);
  await waitFor(() => expect(callsOf("kafka.group.delete")).toMatchObject([{ bootstrapServers: "broker:9093" }]));
  setEdited({ kafka: otherCluster.kafka });
  await screen.findByText(GROUP_HINT);
  fireEvent.click(await groupCell());
  deletion.resolve({});
  await waitFor(() => expect(statusMessages()).toHaveLength(1));
  expect((await groupCell()).closest("tr")!.getAttribute("aria-selected")).toBe("true");
});

it("does not show the offsets of a deleted group for a new group with the same name", async () => {
  overrides["kafka.group.delete"] = {};
  await openGroup();
  fireEvent.click(screen.getByText("Delete group…"));
  resolveDialog(true);
  await screen.findByText(GROUP_HINT);
  overrides["kafka.group"] = new Promise(() => {});
  fireEvent.click(await groupCell());
  await waitFor(() => expect(callsOf("kafka.group")).toHaveLength(2));
  expect(screen.queryByText("broker:9093")).toBeNull();
});

it("keeps a partitions dialog of the new servers open when the old servers answer late", async () => {
  const addition = Promise.withResolvers<unknown>();
  overrides["kafka.topic.addPartitions"] = addition.promise;
  const [edited, setEdited] = createSignal(conn);
  render(() => <KafkaView conn={edited()} tabKey="conn:k" />);
  menuItem(await topicCell("orders"), "Add Partitions…")!.onClick!();
  fireEvent.input(screen.getByLabelText("New total"), { target: { value: "6" } });
  fireEvent.click(dialogButton("Add partitions"));
  setEdited(otherCluster);
  menuItem(await topicCell("payments"), "Add Partitions…")!.onClick!();
  addition.resolve({});
  await waitFor(() => expect(statusMessages()).toHaveLength(1));
  expect(screen.getByRole("dialog").textContent).toContain("Add partitions to payments");
});

it("closes the partitions dialog when the servers change", async () => {
  const [edited, setEdited] = createSignal(conn);
  render(() => <KafkaView conn={edited()} tabKey="conn:k" />);
  menuItem(await topicCell("orders"), "Add Partitions…")!.onClick!();
  expect(screen.getByRole("dialog")).toBeTruthy();
  setEdited(otherCluster);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("refreshes at the chosen interval but does not load the messages again, and has no web link", async () => {
  setState("activeTab", "conn:k");
  setSetting("autorefresh:k", 0.02);
  try {
    await openMessages();
    render(() => <>{headerActions()}</>);
    expect(screen.getByTitle("Refresh (⌘R)")).toBeTruthy();
    expect(screen.queryByTitle("Open in browser")).toBeNull();
    fireEvent.click(screen.getByText("Load"));
    await screen.findByText("key-41");
    const reads = callsOf("kafka.topic").length;
    await waitFor(() => expect(callsOf("kafka.topic").length).toBeGreaterThan(reads + 1));
    expect(callsOf("kafka.messages")).toHaveLength(1);
    expect(screen.getByText("key-41")).toBeTruthy();
  } finally {
    setSetting("autorefresh:k", 0);
    setState("activeTab", null);
  }
});

it.each<[string, (cell: HTMLElement) => void]>([
  ["a double-click", (cell) => fireEvent.dblClick(cell)],
  ["Enter", (cell) => { fireEvent.click(cell); fireEvent.keyDown(cell.closest("table")!, { key: "Enter" }); }],
  ["the menu", (cell) => menuItem(cell, "Open Consumer Group")!.onClick!()],
])("opens the consumer group of a topic with %s", async (_action, open) => {
  await openTopic("Consumers");
  open(await screen.findByText("billing"));
  expect(await screen.findByText("broker:9093")).toBeTruthy();
  const groups = screen.getByPlaceholderText("Filter groups").closest(".toolbar")!.nextElementSibling as HTMLElement;
  expect((await within(groups).findByText("billing", { selector: "td" })).closest("tr")!.getAttribute("aria-selected")).toBe("true");
});

// The computer that runs the tests can be in UTC, so the tests set another zone.
function useLocalZone(zone: string) {
  const systemZone = process.env.TZ;
  process.env.TZ = zone;
  onTestFinished(() => {
    if (systemZone === undefined) delete process.env.TZ;
    else process.env.TZ = systemZone;
  });
}

it("reads the start time of a reset and of a search in UTC when the settings show UTC", async () => {
  useLocalZone("Asia/Ho_Chi_Minh");
  setSetting("timeZone", "utc");
  onTestFinished(() => setSetting("timeZone", "local"));
  const time = Date.UTC(2026, 0, 10, 12);
  overrides["kafka.group"] = emptyGroup;
  fireEvent.click(await openGroup());
  fireEvent.change(screen.getByLabelText("Position"), { target: { value: "time" } });
  fireEvent.input(document.querySelector("input[type=datetime-local]")!, { target: { value: "2026-01-10T12:00:00" } });
  fireEvent.click(dialogButton("Reset"));
  await waitFor(() => expect(callsOf("kafka.group.resetOffsets")).toEqual([expect.objectContaining({ time })]));
  cleanup();

  await openMessages();
  fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "time" } });
  fireEvent.input(screen.getByLabelText("Start time"), { target: { value: "2026-01-10T12:00:00" } });
  fireEvent.click(screen.getByText("Load"));
  await waitFor(() => expect(callsOf("kafka.messages")).toEqual([expect.objectContaining({ time })]));
});

async function openMessagesOfEditableConnection() {
  const [edited, setEdited] = createSignal(conn);
  render(() => <KafkaView conn={edited()} tabKey="conn:k" />);
  fireEvent.click(await screen.findByText("orders"));
  fireEvent.click(await screen.findByText("Messages", { selector: ".subtab-label" }));
  await screen.findByText("Partition 1");
  return setEdited;
}

const otherCluster: Connection = { ...conn, kafka: { ...conn.kafka!, bootstrapServers: "other:9093" } };

it("removes the loaded messages after an edit of the servers, but not after a rename", async () => {
  const edit = await openMessagesOfEditableConnection();
  fireEvent.click(screen.getByText("Load"));
  await screen.findByText("key-41");
  edit({ ...conn, name: "new name", kafka: { ...conn.kafka! } });
  expect(screen.getByText("key-41")).toBeTruthy();
  edit(otherCluster);
  expect(screen.queryByText("key-41")).toBeNull();
  await screen.findByText("Select a topic to see its details");
  const topicCalls = callsOf("kafka.topic").filter((p) => p.bootstrapServers === "other:9093");
  expect(topicCalls).toEqual([]);
});

it.each([
  ["answer", (load: PromiseWithResolvers<unknown>) => load.resolve({ messages: [message(41, "old")], complete: true })],
  ["error", (load: PromiseWithResolvers<unknown>) => load.reject("old cluster failed")],
])("ignores a late %s of the old servers and can load again", async (_case, finish) => {
  const edit = await openMessagesOfEditableConnection();
  const load = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = load.promise;
  fireEvent.click(screen.getByText("Load"));
  await screen.findByRole("button", { name: "Loading…" });
  edit(otherCluster);
  fireEvent.click(await screen.findByText("orders"));
  fireEvent.click(await screen.findByText("Messages", { selector: ".subtab-label" }));
  finish(load);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("key-41")).toBeNull();
  expect(screen.queryByText(/old cluster failed/)).toBeNull();
  expect((screen.getByText("Load") as HTMLButtonElement).disabled).toBe(false);
});

it("ignores a late answer for the topic that was open before", async () => {
  await openMessages();
  const load = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = load.promise;
  fireEvent.click(screen.getByText("Load"));
  fireEvent.click(screen.getByText("payments"));
  fireEvent.click(await screen.findByText("Messages", { selector: ".subtab-label" }));
  load.resolve({ messages: [message(41, "old")], complete: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("key-41")).toBeNull();
  expect(screen.getByText("Load")).toBeTruthy();
});

const FOLLOW_INTERVAL_MS = 2000;
const messageCalls = () => callsOf("kafka.messages").length;
const button = (label: string) => screen.getByText<HTMLButtonElement>(label, { selector: ".toolbar button" });
const tableWrap = () => screen.getByText("Offset", { selector: "th" }).closest<HTMLElement>(".table-wrap")!;
const showMessages = (...offsets: number[]) => {
  overrides["kafka.messages"] = { messages: offsets.map((offset) => message(offset, `value-${offset}`)), complete: true };
};
const nextPoll = () => vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS);

async function startFollowing() {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "follow" } });
  fireEvent.click(button("Load"));
  await vi.advanceTimersByTimeAsync(0);
}

function activateTab() {
  setState("activeTab", "conn:k");
  onTestFinished(() => setState("activeTab", null));
}

async function followMessages() {
  activateTab();
  const view = await openMessages();
  await startFollowing();
  return view;
}

function setDocumentVisibility(value: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(value);
  document.dispatchEvent(new Event("visibilitychange"));
}

it("follows new messages with a request 2 seconds after each answer, without a loading state", async () => {
  await followMessages();
  expect([...screen.getByLabelText<HTMLSelectElement>("Start position").options].map((o) => o.label).slice(0, 2))
    .toEqual(["Latest", "Follow new"]);
  expect(callsOf("kafka.messages")).toEqual([{ ...connectionParams, topic: "orders", from: "latest", limit: 50 }]);
  expect(screen.getByText("key-41")).toBeTruthy();

  const poll = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = poll.promise;
  await vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS - 1);
  expect(messageCalls()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(messageCalls()).toBe(2);
  expect(button("Stop").disabled).toBe(false);
  expect(tableWrap().getAttribute("aria-busy")).toBeNull();
  await nextPoll();
  expect(messageCalls()).toBe(2);

  poll.resolve({ messages: [message(42, "new")], complete: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(screen.getByText("key-42")).toBeTruthy();
  await nextPoll();
  expect(messageCalls()).toBe(3);
});

it("shows Stop during the first request, and Stop ignores its answer", async () => {
  const first = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = first.promise;
  await followMessages();
  fireEvent.click(button("Stop"));
  expect(button("Load").disabled).toBe(false);
  first.resolve({ messages: [message(41, "old")], complete: true });
  await nextPoll();
  expect(screen.queryByText("key-41")).toBeNull();
  expect(messageCalls()).toBe(1);
});

it("keeps the selected message open while it follows, also when the message leaves the list", async () => {
  await followMessages();
  fireEvent.click(screen.getByText("key-41"));
  const detail = screen.getByText("Partition 0, offset 41");
  showMessages(42, 41);
  await nextPoll();
  expect(screen.getByText("Partition 0, offset 41")).toBe(detail);
  expect(screen.getByText("key-41", { selector: "tr[data-row] td" }).closest("tr")!.getAttribute("aria-selected")).toBe("true");
  showMessages(43, 42);
  await nextPoll();
  expect(screen.queryByText("key-41", { selector: "tr[data-row] td" })).toBeNull();
  expect(screen.getByText("Partition 0, offset 41")).toBe(detail);
  fireEvent.click(screen.getByText("key-43"));
  expect(screen.getByText("Partition 0, offset 43")).toBeTruthy();
  showMessages(44);
  await nextPoll();
  fireEvent.click(screen.getByTitle("Close details"));
  expect(screen.queryByText("Partition 0, offset 43")).toBeNull();
});

it("keeps the scroll position of a long list while it follows", async () => {
  const count = 500;
  const rowHeight = 26;
  const { scrollTo } = HTMLElement.prototype;
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: ScrollToOptions | number) {
    this.scrollTop = (to as ScrollToOptions).top ?? 0;
    fireEvent.scroll(this);
  } as typeof HTMLElement.prototype.scrollTo;
  const spies = [
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320),
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(rowHeight * count),
  ];
  onTestFinished(() => { HTMLElement.prototype.scrollTo = scrollTo; spies.forEach((spy) => spy.mockRestore()); });
  const newest = (end: number) => Array.from({ length: count }, (_, i) => end - i);
  showMessages(...newest(1000));
  await followMessages();
  await vi.advanceTimersByTimeAsync(100);
  const top = rowHeight * 200;
  tableWrap().scrollTop = top;
  fireEvent.scroll(tableWrap());
  expect(screen.getByText("key-800")).toBeTruthy();
  showMessages(...newest(1001));
  await nextPoll();
  await vi.advanceTimersByTimeAsync(100);
  expect(messageCalls()).toBe(2);
  expect(tableWrap().scrollTop).toBe(top);
  expect(screen.getByText("key-801")).toBeTruthy();
  expect(screen.queryByText("key-1001")).toBeNull();
});

it("keeps the notes in the page between polls", async () => {
  overrides["kafka.messages"] = { messages: [message(41, "a")], complete: false, registryError: "Cannot connect" };
  await followMessages();
  const notes = [screen.getByText(/Some messages are missing/), screen.getByText(/The schema registry failed/)];
  overrides["kafka.messages"] = { messages: [message(42, "b")], complete: false, registryError: "Cannot connect" };
  await vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS - 1);
  expect(notes.every((note) => note.isConnected)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(screen.getByText("key-42")).toBeTruthy();
  expect(notes.every((note) => note.isConnected)).toBe(true);
});

it.each<[string, () => void]>([
  ["Stop", () => fireEvent.click(button("Stop"))],
  ["a new partition", () => fireEvent.change(screen.getByLabelText("Partition"), { target: { value: "1" } })],
  ["a new start", () => fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "latest" } })],
  ["a new text", () => fill("Contains", "a")],
  ["a new limit", () => fireEvent.change(screen.getByLabelText("Limit"), { target: { value: "100" } })],
])("stops to follow after %s, and ignores a late answer", async (_case, stop) => {
  await followMessages();
  const late = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = late.promise;
  await nextPoll();
  stop();
  expect(button("Load").disabled).toBe(false);
  late.resolve({ messages: [message(42, "late")], complete: true });
  await nextPoll();
  expect(screen.getByText("key-41")).toBeTruthy();
  expect(screen.queryByText("key-42")).toBeNull();
  expect(messageCalls()).toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not let a late answer of a stopped poll replace the messages of a new load", async () => {
  await followMessages();
  const late = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = late.promise;
  await nextPoll();
  fireEvent.click(button("Stop"));
  fireEvent.change(screen.getByLabelText("Start position"), { target: { value: "earliest" } });
  const load = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = load.promise;
  fireEvent.click(button("Load"));
  late.reject("late error");
  await vi.advanceTimersByTimeAsync(0);
  expect(button("Loading…").disabled).toBe(true);
  expect(screen.queryByText(/late error/)).toBeNull();
  load.resolve({ messages: [message(5, "first")], complete: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(screen.getByText("key-5")).toBeTruthy();
});

it("stops to follow after an error and shows it, and Retry follows again", async () => {
  await followMessages();
  overrides["kafka.messages"] = new Error("The broker is down");
  await nextPoll();
  expect(screen.getByText(/The broker is down/)).toBeTruthy();
  expect(button("Load")).toBeTruthy();
  await nextPoll();
  expect(messageCalls()).toBe(2);
  showMessages(42);
  fireEvent.click(screen.getByText("Retry"));
  await nextPoll();
  expect(button("Stop")).toBeTruthy();
  expect(messageCalls()).toBe(4);
});

it("stops to follow after an edit of the connection, but not after a rename", async () => {
  activateTab();
  // The store of the app changes a connection in place.
  const [edited, setEdited] = createStore<Connection>({ ...conn });
  render(() => <KafkaView conn={edited} tabKey="conn:k" />);
  fireEvent.click(await screen.findByText("orders"));
  fireEvent.click(await screen.findByText("Messages", { selector: ".subtab-label" }));
  await screen.findByText("Partition 1");
  await startFollowing();
  setEdited({ name: "new name" });
  await nextPoll();
  expect(messageCalls()).toBe(2);
  setEdited({ kafka: { ...conn.kafka!, tls: false } });
  await nextPoll();
  expect(button("Load")).toBeTruthy();
  expect(messageCalls()).toBe(2);
});

const openSubtab = (name: string) => fireEvent.click(screen.getByText(name, { selector: ".subtab-label" }));

it.each<[string, () => void, () => void]>([
  ["another topic tab is open", () => openSubtab("Config"), () => openSubtab("Messages")],
  ["another tab of the app is active", () => setState("activeTab", "conn:other"), () => setState("activeTab", "conn:k")],
  ["the window is hidden", () => setDocumentVisibility("hidden"), () => setDocumentVisibility("visible")],
])("sends no request while %s, and then continues", async (_case, hide, show) => {
  onTestFinished(() => { vi.restoreAllMocks(); });
  await followMessages();
  hide();
  await vi.advanceTimersByTimeAsync(5 * FOLLOW_INTERVAL_MS);
  expect(messageCalls()).toBe(1);
  showMessages(42);
  show();
  await vi.advanceTimersByTimeAsync(0);
  expect(messageCalls()).toBe(2);
  expect(screen.getByText("key-42")).toBeTruthy();
  hide();
  show();
  await vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS - 1);
  expect(messageCalls()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(messageCalls()).toBe(3);
});

it.each(["between two polls", "during a poll"])("sends no request after the removal of the view %s", async (moment) => {
  const { unmount } = await followMessages();
  const poll = Promise.withResolvers<unknown>();
  overrides["kafka.messages"] = poll.promise;
  if (moment === "during a poll") await nextPoll();
  expect(button("Stop")).toBeTruthy();
  const sent = messageCalls();
  unmount();
  poll.resolve({ messages: [], complete: true });
  await vi.advanceTimersByTimeAsync(5 * FOLLOW_INTERVAL_MS);
  expect(messageCalls()).toBe(sent);
});

const selectedTopic = () => document.querySelector("tr.selected")?.getAttribute("data-row");

it("shows a requested topic when the view opens after the request", async () => {
  requestAppSelection("k", "orders");
  mount();
  await waitFor(() => expect(selectedTopic()).toBe("orders"));
  expect(callsOf("kafka.topic")[0]).toMatchObject({ topic: "orders" });
  expect(pendingAppSelection("k")).toBeUndefined();
});

it("shows a requested topic also when the filter hides it", async () => {
  mount();
  await screen.findByText("orders");
  const filter = screen.getByPlaceholderText("Filter topics") as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "pay" } });
  requestAppSelection("k", "orders");
  await waitFor(() => expect(selectedTopic()).toBe("orders"));
  expect(filter.value).toBe("");
});

it("shows a requested topic also when a different tab is open", async () => {
  mount();
  fireEvent.click(await screen.findByText("Consumer groups"));
  await screen.findByText("billing");
  requestAppSelection("k", "orders");
  await waitFor(() => expect(selectedTopic()).toBe("orders"));
});

it("shows a requested topic also when two views are open and both show their consumer groups", async () => {
  const views = ["k", "k2"].map((id) =>
    within(render(() => <KafkaView conn={{ ...conn, id }} tabKey={`conn:${id}`} />).container));
  const activeTabs = () => views.map((view) => view.getAllByRole("tab", { selected: true })[0].textContent);
  const openGroups = async (view: (typeof views)[number]) => {
    fireEvent.click(view.getByText("Consumer groups", { selector: ".subtab-label" }));
    await view.findByText("billing");
  };
  for (const topic of ["orders", "payments"]) {
    await Promise.all(views.map(openGroups));
    requestAppSelection("k2", topic);
    await waitFor(() => expect(views[1].getByText(topic, { selector: ".app-name" })).toBeTruthy());
    expect(activeTabs()).toEqual(["Consumer groups", "Topics"]);
    requestAppSelection("k", topic);
    await waitFor(() => expect(views[0].getByText(topic, { selector: ".app-name" })).toBeTruthy());
    expect(activeTabs()).toEqual(["Topics", "Topics"]);
  }
});

it("reads no topic data on auto-refresh while the groups are open, and shows the kept data at once after it", async () => {
  setSetting("autorefresh:k", 0.02);
  try {
    await openTopic("Consumers");
    render(() => <>{headerActions()}</>);
    await screen.findByText("billing");
    const openTab = (name: string) => fireEvent.click(screen.getByText(name, { selector: ".subtab-label" }));
    openTab("Consumer groups");
    const groupReads = (ofTopic: boolean) => callsOf("kafka.groups").filter((params) => "topic" in params === ofTopic).length;
    const topicReads = () => [callsOf("kafka.topics").length, callsOf("kafka.topic").length, groupReads(true)];
    const before = topicReads();
    const refreshed = groupReads(false) + 3;
    await waitFor(() => expect(groupReads(false)).toBeGreaterThan(refreshed));
    expect(topicReads()).toEqual(before);
    const never = new Promise(() => {});
    overrides = { "kafka.topics": never, "kafka.topic": never, "kafka.groups": never };
    openTab("Topics");
    expect(screen.getByText("payments")).toBeTruthy();
    expect(screen.getByText("billing")).toBeTruthy();
    await waitFor(() => expect(callsOf("kafka.topics").length).toBeGreaterThan(before[0]));
  } finally {
    setSetting("autorefresh:k", 0);
  }
});

it("creates a topic with the Enter key, but not without a name", async () => {
  overrides["kafka.topic.create"] = {};
  await openTopicDialog();
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
  expect(callsOf("kafka.topic.create")).toEqual([]);
  fill("Name", "clicks");
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.create")).toHaveLength(1);
});

it("saves a topic setting with the Enter key, but not without a name", async () => {
  overrides["kafka.topic.setConfig"] = {};
  await openTopic("Config");
  await settingCell();
  fireEvent.click(screen.getByText("Add setting…"));
  fireEvent.keyDown(screen.getByLabelText("Value"), { key: "Enter" });
  expect(callsOf("kafka.topic.setConfig")).toEqual([]);
  fill("Name", "retention.ms");
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
  expect(callsOf("kafka.topic.setConfig")).toEqual([]);
  expect(document.activeElement).toBe(screen.getByLabelText("Value"));
  fill("Value", "1000");
  fireEvent.keyDown(screen.getByLabelText("Value"), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.setConfig")).toHaveLength(1);
});

it("closes the dialog of a setting that did not change with the Enter key, and saves nothing", async () => {
  await openTopic("Config");
  fireEvent.dblClick(await settingCell());
  fireEvent.keyDown(screen.getByLabelText("Value"), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(callsOf("kafka.topic.setConfig")).toEqual([]);
});

it("does not create a topic with the Enter key while a setting has no name or no value", async () => {
  overrides["kafka.topic.create"] = {};
  await openTopicDialog();
  fill("Name", "clicks");
  fireEvent.click(screen.getByText("Add setting"));
  fill("Setting name", "cleanup.policy");
  fireEvent.keyDown(screen.getByLabelText("Setting name"), { key: "Enter" });
  expect(callsOf("kafka.topic.create")).toEqual([]);
  expect(document.activeElement).toBe(screen.getByLabelText("Setting value"));
  fill("Setting value", "compact");
  fireEvent.keyDown(screen.getByLabelText("Setting value"), { key: "Enter" });
  await waitFor(() => expect(callsOf("kafka.topic.create")).toMatchObject([{ configs: { "cleanup.policy": "compact" } }]));
});

it("shows the topics, the groups and the subjects in natural order", async () => {
  const names = ["n1", "n10", "n2"];
  overrides["kafka.topics"] = names.map((name) => ({ name, partitions: 1, replication: 1, internal: false, underReplicated: 0 }));
  overrides["kafka.groups"] = { groups: names.map((groupId) => ({ groupId, state: "Empty", members: 0, lag: 0 })), complete: true };
  overrides["kafka.subjects"] = names;
  mount({ ...conn.kafka!, schemaRegistryUrl: "http://registry" });
  const visible = (tab: string) => {
    fireEvent.click(screen.getByText(tab));
    return waitFor(() => expect(screen.getAllByText(/^n\d+$/).map((cell) => cell.textContent)).toEqual(["n1", "n2", "n10"]));
  };
  for (const tab of ["Topics", "Consumer groups", "Schemas"]) await visible(tab);
});

it("gives the first focus of the send dialog to the key, not to the partition list", async () => {
  await openSendDialog();
  expect(document.activeElement).toBe(screen.getByLabelText("Key", { selector: ".modal input" }));
});

it("keeps the open tab when the user selects a different topic", async () => {
  await openTopic("Config");
  await screen.findByText("cleanup.policy");
  fireEvent.click(await topicCell("payments"));
  await waitFor(() => expect(callsOf("kafka.topic").at(-1)).toMatchObject({ topic: "payments" }));
  expect(await screen.findByText("cleanup.policy")).toBeTruthy();
});

it("loads the messages of a partition from the list of partitions", async () => {
  await openTopic("Partitions");
  fireEvent.dblClick(await screen.findByText("42"));
  await screen.findByText("key-41");
  expect(callsOf("kafka.messages")).toEqual([expect.objectContaining({ topic: "orders", partition: 0, from: "latest" })]);
  expect(screen.getByLabelText<HTMLSelectElement>("Partition").value).toBe("0");
});

it("starts the send dialog with the content of a message, and offers this only for text", async () => {
  overrides["kafka.produce"] = { partition: 0, offset: 42 };
  overrides["kafka.messages"] = { complete: true, messages: [
    message(41, "hello", { headers: [{ key: "source", value: "test", binary: false }] }),
    message(40, "00 01", { valueBinary: true }),
    message(39, '{"id":1}', { valueSchema: "Avro, ID 5" }),
    message(38, null),
  ] };
  await openMessages();
  fireEvent.click(screen.getByText("Load"));
  const cell = await screen.findByText("key-41");
  for (const other of ["key-40", "key-39"]) expect(menuItem(screen.getByText(other), "Send Copy…")).toBeUndefined();

  menuItem(cell, "Send Copy…")!.onClick!();
  fireEvent.click(dialogButton("Send"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  menuItem(screen.getByText("key-38"), "Send Copy…")!.onClick!();
  fireEvent.click(dialogButton("Send"));
  await waitFor(() => expect(callsOf("kafka.produce")).toEqual([
    expect.objectContaining({ topic: "orders", key: "key-41", value: "hello", headers: [{ key: "source", value: "test" }] }),
    expect.objectContaining({ topic: "orders", key: "key-38", value: null, headers: [] }),
  ]));
});

it("marks the topics and the partitions with missing replicas or without a leader", async () => {
  const topic = { partitions: 3, replication: 2, internal: false };
  overrides["kafka.topics"] = [
    { ...topic, name: "orders", underReplicated: 2, leaderless: 1 },
    { ...topic, name: "payments", underReplicated: 2, leaderless: 0 },
    { ...topic, name: "refunds", underReplicated: 0, leaderless: 0 },
  ];
  await openTopic("Partitions");
  const tone = (text: string) => [...document.querySelectorAll(".status-cell")]
    .find((cell) => cell.textContent === text)?.querySelector(".status-icon")?.classList[1];
  expect(["1 without a leader", "2 under-replicated", "In sync"].map(tone)).toEqual(["error", "pending", "success"]);
  await waitFor(() => expect(["1", "None"].map(tone)).toEqual(["pending", "error"]));
});

it("shows the meaning of a setting in its list, and of the new value in the dialog", async () => {
  overrides["kafka.topic"] = { partitions: [], configs: [{ name: "retention.ms", value: "604800000", ofTopic: true }] };
  await openTopic("Config");
  await screen.findByText("7 d");
  fireEvent.dblClick(screen.getByText("retention.ms"));
  fireEvent.input(await screen.findByLabelText("Value"), { target: { value: "3600000" } });
  expect(screen.getByText("= 1 h")).toBeTruthy();
});

const LAG = { topic: "orders", clientId: null };

it("shows the messages that a consumer group did not read yet, from its committed offset", async () => {
  overrides["kafka.group"] = { state: "Stable", coordinator: null, offsets: [
    { ...LAG, partition: 0, committed: 42, end: 42, lag: 0 },
    { ...LAG, partition: 1, committed: 10, end: 17, lag: 7 },
  ] };
  mount();
  fireEvent.click(await screen.findByText("Consumer groups"));
  fireEvent.click(await screen.findByText("billing"));
  await screen.findByText("10");
  expect(menuItem(screen.getAllByText("42")[0], "Show Unread Messages")!.disabled).toBe(true);
  menuItem(screen.getByText("10"), "Show Unread Messages")!.onClick!();
  await waitFor(() => expect(callsOf("kafka.messages")).toEqual([
    expect.objectContaining({ topic: "orders", partition: 1, from: "offset", offset: 10 }),
  ]));
  expect((screen.getByLabelText("Partition") as HTMLSelectElement).value).toBe("1");
  expect((screen.getByLabelText("Offset") as HTMLInputElement).value).toBe("10");
});
