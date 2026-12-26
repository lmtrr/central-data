// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Show } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { togglePin } from "../pinnedFolders";
import { setState, state } from "../store";
import { onFolderRequest, onTableSelection, pendingAppSelection } from "../viewRequests";
import EmrView from "../views/EmrView";
import { queryClient, sparkQuery } from "../views/spark/query";
import CommandPalette, { setPaletteOpen } from "./CommandPalette";
import { rankItems } from "./palette/rank";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));

const zeppelin: Connection = { id: "z", name: "lab", type: "zeppelin", url: "http://z", authType: "none" };
const spark: Connection = { id: "s", name: "history", type: "spark-history", url: "http://s", authType: "none" };
const yarn: Connection = { id: "y", name: "cluster", type: "yarn", url: "http://y", authType: "none" };
const master: Connection = { id: "m", name: "standalone", type: "spark-master", url: "http://m", authType: "none" };
const emr = { id: "e", name: "aws", type: "emr", authType: "none", emr: { region: "us-east-1" } } as Connection;
const kafka = { id: "k", name: "events", type: "kafka", authType: "none", kafka: { bootstrapServers: "b:9092" } } as Connection;
const flink: Connection = { id: "f", name: "streams", type: "flink", url: "http://f", authType: "none" };
const NOTES_KEY = ["z", "zeppelin.notes"];

beforeEach(() => {
  call.mockReset();
  setState({ connections: [zeppelin, spark], tabs: [], activeTab: null, settings: {} });
});

afterEach(() => {
  setPaletteOpen(false);
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
});

const item = (label: string) => ({ label, hint: "Command" });
const labels = () => [...document.querySelectorAll(".palette-label")].map((e) => e.textContent);

function openPalette() {
  render(() => <CommandPalette />);
  setPaletteOpen(true);
}

function search(text: string) {
  fireEvent.input(screen.getByRole("combobox"), { target: { value: text } });
}

it("puts the start of a name before the start of a word, a part of a word and loose letters", () => {
  const items = ["Show past runs", "Unsparked", "Daily Spark", "Spark prod", "Refresh"].map(item);
  expect(rankItems(items, "spa").map((i) => i.label)).toEqual(["Spark prod", "Daily Spark", "Unsparked", "Show past runs"]);
});

it("looks for loose letters only in the name, and for complete words also in the hint", () => {
  const items = [{ label: "1. Flink Basics", hint: "Note · Flink Tutorial · Zep real" }, { label: "Settings", hint: "Command" }];
  expect(rankItems(items, "sett").map((i) => i.label)).toEqual(["Settings"]);
  expect(rankItems(items, "stgs").map((i) => i.label)).toEqual(["Settings"]);
  expect(rankItems(items, "zep basics").map((i) => i.label)).toEqual(["1. Flink Basics"]);
});

it("tells a screen reader that a search has no results", () => {
  openPalette();
  expect(screen.getByRole("status").textContent).toBe("");
  search("zzzz");
  expect(screen.getByRole("status").textContent).toContain("No results");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("combobox").getAttribute("aria-expanded")).toBe("false");
});

it("shows an open connection, an open note and the open settings one time", () => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Set of lab data", path: "/Set of lab data" }]);
  setState("tabs", [
    { key: "conn:z", kind: "connection", title: "lab", connectionType: "zeppelin" },
    { key: "note:z:n1", kind: "note", title: "Set of lab data", connectionType: "zeppelin", connectionId: "z", noteId: "n1" },
    { key: "settings", kind: "settings", title: "Settings" },
  ]);
  openPalette();
  search("lab");
  expect(labels().slice(0, 2)).toEqual(["lab", "Set of lab data"]);
  search("set");
  expect(labels().slice(0, 2)).toEqual(["Settings", "Set of lab data"]);
  expect(labels().filter((label) => label === "Settings" || label === "Set of lab data")).toHaveLength(2);
});

it.each(["venue", "finance"])("finds a cached note by '%s' and opens it without a sidecar call", (text) => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/finance/Revenue" }]);
  openPalette();
  search(text);
  expect(screen.getByText("Note · finance · lab")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.tabs).toMatchObject([{ key: "note:z:n1", kind: "note", title: "Revenue", connectionId: "z", noteId: "n1" }]);
  expect(call).not.toHaveBeenCalled();
});

it("does not show a note in the Zeppelin trash", () => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/~Trash/Revenue" }]);
  openPalette();
  search("revenue");
  expect(labels()).toEqual([]);
});

it("does not show the notes of a disabled connection", () => {
  setState("connections", [{ ...zeppelin, enabled: false }]);
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/Revenue" }]);
  openPalette();
  search("revenue");
  expect(labels()).toEqual([]);
});

it("finds an application one time by its ID and opens its connection with the application selected", () => {
  const app = { id: "application_1700000000000_0042", name: "Nightly load", attempts: [] };
  queryClient.setQueryData(["s", "spark.applications", {}], [app]);
  queryClient.setQueryData(["s", "spark.applications", { limit: 100 }], [app]);
  openPalette();
  search(app.id);
  expect(labels()).toEqual(["Nightly load"]);
  fireEvent.click(screen.getByText("Nightly load"));
  expect(state.activeTab).toBe("conn:s");
  expect(pendingAppSelection("s")).toBe(app.id);
  expect(call).not.toHaveBeenCalled();
});

it("finds a cached YARN application and opens its connection with the application selected", () => {
  setState("connections", [yarn]);
  const id = "application_1700000000000_0043";
  queryClient.setQueryData(["y", "yarn.applications", {}], [{ id, name: "Hourly load" }, { id: "application_1700000000000_0044", name: null }]);
  openPalette();
  search("application_17");
  expect(labels()).toEqual(expect.arrayContaining(["Hourly load", "application_1700000000000_0044"]));
  expect(screen.getByText(`YARN application · ${id} · cluster`)).toBeTruthy();
  fireEvent.click(screen.getByText("Hourly load"));
  expect(state.activeTab).toBe("conn:y");
  expect(pendingAppSelection("y")).toBe(id);
  expect(call).not.toHaveBeenCalled();
});

it("finds a cached Spark Standalone application and opens its connection with the application selected", () => {
  setState("connections", [master]);
  const id = "app-20260101000000-0001";
  queryClient.setQueryData(["m", "sparkMaster.state", {}], { applications: [{ id, name: "Hourly load" }] });
  openPalette();
  search("hourly");
  expect(screen.getByText(`Spark Standalone application · ${id} · standalone`)).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /Hourly load/ }));
  expect(state.activeTab).toBe("conn:m");
  expect(pendingAppSelection("m")).toBe(id);
  expect(call).not.toHaveBeenCalled();
});

it("finds a cluster of each cached EMR list and page one time, and opens its connection with the cluster selected", () => {
  setState("connections", [emr]);
  const [first, second, third] = ["j-1", "j-2", "j-3"].map((id) => ({ id, name: `Nightly ${id}` }));
  const pages = (...lists: unknown[][]) => ({ pages: lists.map((clusters) => ({ clusters, marker: null })), pageParams: [] });
  queryClient.setQueryData(["e", "emr.clusters", {}], pages([first], [second]));
  queryClient.setQueryData(["e", "emr.clusters", { states: ["RUNNING"] }], pages([first, third]));
  openPalette();
  search("nightly");
  expect(labels().sort()).toEqual(["Nightly j-1", "Nightly j-2", "Nightly j-3"]);
  expect(screen.getByText("EMR cluster · j-2 · aws")).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /Nightly j-2/ }));
  expect(state.activeTab).toBe("conn:e");
  expect(pendingAppSelection("e")).toBe("j-2");
  expect(call).not.toHaveBeenCalled();
});

it("finds a cached Kafka topic one time, but no internal topic, and opens its connection with the topic selected", () => {
  setState("connections", [kafka]);
  const topics = [{ name: "orders", internal: false }, { name: "__orders_state", internal: true }];
  queryClient.setQueryData(["k", "kafka.topics", { bootstrapServers: "old:9092" }], topics);
  queryClient.setQueryData(["k", "kafka.topics", { bootstrapServers: "b:9092" }], topics);
  openPalette();
  search("orders");
  expect(labels()).toEqual(["orders"]);
  expect(screen.getByText("Kafka topic · events")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.activeTab).toBe("conn:k");
  expect(pendingAppSelection("k")).toBe("orders");
  expect(call).not.toHaveBeenCalled();
});

it.each(["hive", "glue"] as const)("finds a table in each loaded %s database, and opens its connection with the table selected", (type) => {
  setState("connections", [{ id: "t", name: "catalog", type, authType: "none" } as Connection]);
  queryClient.setQueryData(["t", `${type}.tables`, { database: "sales" }], ["orders"]);
  queryClient.setQueryData(["t", `${type}.tables`, { database: "staging" }], ["orders", "clicks"]);
  const selected = vi.fn();
  render(() => { onTableSelection("t", selected); return null; });
  openPalette();
  search("orders");
  expect(labels()).toEqual(["orders", "orders"]);
  expect(screen.getByText("Table · sales · catalog")).toBeTruthy();
  fireEvent.click(screen.getByText("Table · staging · catalog"));
  expect(state.activeTab).toBe("conn:t");
  expect(selected.mock.calls).toEqual([["staging", "orders"]]);
  expect(call).not.toHaveBeenCalled();
});

it("finds a cached Flink job and opens its connection with the job selected", () => {
  setState("connections", [flink]);
  queryClient.setQueryData(["f", "flink.jobs", {}], [{ id: "a1b2", name: "Order totals" }]);
  openPalette();
  search("order");
  expect(screen.getByText("Flink job · a1b2 · streams")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.activeTab).toBe("conn:f");
  expect(pendingAppSelection("f")).toBe("a1b2");
  expect(call).not.toHaveBeenCalled();
});

it("does not show the YARN applications of a disabled connection", () => {
  setState("connections", [{ ...yarn, enabled: false }]);
  queryClient.setQueryData(["y", "yarn.applications", {}], [{ id: "application_1_1", name: "Hourly load" }]);
  openPalette();
  search("hourly");
  expect(labels()).toEqual([]);
});

const HOUR_MS = 3_600_000;

function closeViewsForAnHour() {
  vi.useFakeTimers();
  cleanup();
  vi.advanceTimersByTime(HOUR_MS);
}

const catalog = (type: "hive" | "glue"): Connection => ({ id: "t", name: "catalog", type, authType: "none" });

it.each<[string, Connection, unknown]>([
  ["spark.applications", spark, [{ id: "1", name: "nightly" }]],
  ["yarn.applications", yarn, [{ id: "1", name: "nightly" }]],
  ["sparkMaster.state", master, { applications: [{ id: "1", name: "nightly" }] }],
  ["kafka.topics", kafka, [{ name: "nightly", internal: false }]],
  ["hive.tables", catalog("hive"), ["nightly"]],
  ["glue.tables", catalog("glue"), ["nightly"]],
  ["flink.jobs", flink, [{ id: "1", name: "nightly" }]],
])("finds an item of the list %s an hour after its view closed", async (method, conn, list) => {
  setState("connections", [conn]);
  call.mockResolvedValue(list);
  render(() => {
    const query = sparkQuery(() => conn, method, () => ({ database: "sales" }));
    return <Show when={query.data()}>loaded</Show>;
  });
  await screen.findByText("loaded");
  closeViewsForAnHour();
  openPalette();
  search("nightly");
  expect(labels()).toEqual(["nightly"]);
});

it("finds an EMR cluster an hour after its view closed", async () => {
  setState("connections", [emr]);
  call.mockResolvedValue({ clusters: [{ id: "j-1", name: "nightly" }], marker: null });
  render(() => <EmrView conn={emr} tabKey="conn:e" />);
  await screen.findByText("nightly");
  closeViewsForAnHour();
  openPalette();
  search("nightly");
  expect(labels()).toEqual(["nightly"]);
});

it("tells why a search without results can miss the content of a connection", () => {
  const reason = /only after you open the connection/;
  openPalette();
  search("revenue");
  expect(screen.getByText(reason)).toBeTruthy();
  setState("connections", []);
  expect(screen.queryByText(reason)).toBeNull();
});

it("shows no notes without a query", () => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/Revenue" }]);
  openPalette();
  expect(labels()).toContain("lab");
  expect(labels()).not.toContain("Revenue");
});

it("shows at most 50 results", () => {
  queryClient.setQueryData(NOTES_KEY, Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, name: `Report ${i}`, path: `/Report ${i}` })));
  openPalette();
  search("report");
  expect(labels()).toHaveLength(50);
});

it("tells a screen reader the highlighted result, and returns the focus when it closes", () => {
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  openPalette();
  const input = screen.getByRole("combobox");
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const highlighted = screen.getByRole("option", { selected: true });
  expect(highlighted.textContent).toContain("history");
  expect(input.getAttribute("aria-activedescendant")).toBe(highlighted.id);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(button);
  button.remove();
});

it("does not run a result when Enter completes the text of an input method", () => {
  openPalette();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", isComposing: true });
  expect(screen.getByRole("combobox")).toBeTruthy();
});

const sectionLabels = (name: string) =>
  [...screen.getByRole("group", { name }).querySelectorAll(".palette-label")].map((e) => e.textContent);

it("starts with the open tabs, then the other connections with the recent ones first, then the commands", () => {
  setState({
    connections: [zeppelin, spark, yarn],
    tabs: [{ key: "conn:s", kind: "connection", title: "history", connectionType: "spark-history" }],
    settings: { recentConnections: ["y", "s"] },
  });
  openPalette();
  expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Open tabs", "Connections", "Commands"]);
  expect(sectionLabels("Open tabs")).toEqual(["history"]);
  expect(sectionLabels("Connections")).toEqual(["cluster", "lab"]);
  search("history");
  expect(screen.queryAllByRole("group")).toEqual([]);
});

it("goes from the first result to the last one with the arrow keys, and back", () => {
  openPalette();
  const input = screen.getByRole("combobox");
  const options = screen.getAllByRole("option");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(options.at(-1)!.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(options[0].getAttribute("aria-selected")).toBe("true");
});

it("scrolls to the selected option and not to a heading", () => {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  openPalette();
  for (let i = 0; i < 2; i++) fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  expect(scrolled).toEqual(screen.getAllByRole("option").slice(1, 3));
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

it("marks the letters of a match only when they are together", () => {
  openPalette();
  search("SIDE");
  expect(document.querySelector("mark")?.textContent).toBe("side");
  search("tgsb");
  expect(labels()).toEqual(["Toggle sidebar"]);
  expect(document.querySelector("mark")).toBeNull();
});

it("shows the keyboard shortcut of a command", () => {
  openPalette();
  expect(screen.getByRole("option", { name: /Toggle sidebar/ }).querySelector(".kbd")?.textContent).toBe("⌘B");
});

it("shows an icon for each result", () => {
  openPalette();
  for (const option of screen.getAllByRole("option")) {
    expect(option.querySelector(".palette-icon")?.childElementCount).toBe(1);
  }
});

function movePointer(target: Element, movementX: number) {
  fireEvent.mouseEnter(target);
  fireEvent(target, new MouseEvent("mousemove", { bubbles: true, movementX, movementY: 0 }));
}

it("highlights the result under the pointer only when the pointer moves", () => {
  openPalette();
  const options = screen.getAllByRole("option");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  // The list scrolled below the pointer.
  movePointer(options[0], 0);
  expect(options[1].getAttribute("aria-selected")).toBe("true");
  movePointer(options[0], 1);
  expect(options[0].getAttribute("aria-selected")).toBe("true");
});

it("shows the first result after a new query", () => {
  openPalette();
  const list = screen.getByRole("listbox");
  list.scrollTop = 100;
  search("e");
  expect(list.scrollTop).toBe(0);
});

it("finds a pinned folder by its path and opens it, but not of a disabled connection", () => {
  const hdfs: Connection = { id: "h", name: "lake", type: "hdfs", url: "http://h", authType: "none" };
  setState("connections", [hdfs, { ...hdfs, id: "off", name: "old lake", enabled: false }]);
  togglePin("h", "/warehouse/sales");
  togglePin("off", "/warehouse/sales");
  const opened: string[] = [];
  render(() => { onFolderRequest("h", (folder) => opened.push(folder)); return null; });
  openPalette();
  search("warehouse");
  expect(labels()).toEqual(["sales"]);
  expect(screen.getByText("Pinned folder · /warehouse/sales · lake")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.activeTab).toBe("conn:h");
  expect(opened).toEqual(["/warehouse/sales"]);
});

it("finds a recent file by its folder and opens it, and shows an open file only as a tab", () => {
  const file = { key: "file:/warehouse/orders.csv", kind: "file" as const, title: "orders.csv", filePath: "/warehouse/orders.csv" };
  setState("settings", { recentItems: [file] });
  openPalette();
  search("warehouse");
  expect(labels()).toEqual(["orders.csv"]);
  expect(screen.getByText("File · /warehouse")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.activeTab).toBe(file.key);
  setPaletteOpen(true);
  search("orders");
  expect(labels()).toEqual(["orders.csv"]);
  expect(screen.getByText("Open tab")).toBeTruthy();
});

it("puts a command before the recent files that match equally well", () => {
  setState("settings", { recentItems: [{ key: "file:/data/a.csv", kind: "file", title: "a.csv", filePath: "/data/a.csv" }] });
  openPalette();
  search("file");
  expect(labels()).toEqual(["Open file", "a.csv"]);
});

const recentNote = (noteId: string, title: string) =>
  ({ key: `note:z:${noteId}`, kind: "note" as const, title, connectionType: "zeppelin" as const, connectionId: "z", noteId });

it("finds a recent note and opens it while the note list is not loaded, and shows an open note only as a tab", () => {
  setState("settings", { recentItems: [recentNote("n1", "Revenue")] });
  openPalette();
  search("revenue");
  expect(labels()).toEqual(["Revenue"]);
  expect(screen.getByText("Note · lab")).toBeTruthy();
  fireEvent.click(screen.getByRole("option"));
  expect(state.activeTab).toBe("note:z:n1");
  setPaletteOpen(true);
  search("revenue");
  expect(labels()).toEqual(["Revenue"]);
  expect(screen.getByText("Open tab")).toBeTruthy();
});

it("uses the loaded note list and not the recent notes", () => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/Revenue" }]);
  setState("settings", { recentItems: [recentNote("n1", "Revenue"), recentNote("gone", "Revenue of last year")] });
  openPalette();
  search("revenue");
  expect(labels()).toEqual(["Revenue"]);
});

it("stops the default action of Enter, because the focus goes back to the button that opened the list", () => {
  openPalette();
  expect(fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" })).toBe(false);
});

it("opens a pasted storage address in each connection that holds it", () => {
  const lake = { id: "l", name: "lake", type: "s3", authType: "none", s3: { bucket: "data", region: "r" } } as Connection;
  setState({ connections: [zeppelin, lake] });
  openPalette();
  search(" s3a://data/sales/a.csv ");
  expect(labels()).toEqual(["s3a://data/sales/a.csv"]);
  expect(screen.getByText("Open in lake")).toBeTruthy();
  const opened = vi.fn();
  render(() => { onFolderRequest("l", opened); return null; });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(opened).toHaveBeenCalledWith("sales/a.csv/");
});

it.each([
  ["http://z/#/notebook/2ABC", ["Daily"]], ["HTTP://Z/#/notebook/2ABC/paragraph/paragraph_1?asIframe", ["Daily"]],
  ["http://z/#/notebook/2NEW", ["2NEW"]], ["http://other/#/notebook/2ABC", []], ["http://z2/#/notebook/2ABC", []],
])("shows the note of the pasted link %s", (link, expected) => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "2ABC", name: "Daily", path: "/team/Daily" }]);
  openPalette();
  search(link);
  expect(labels()).toEqual(expected);
  if (expected.length === 0) return;
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(state.tabs.map((tab) => [tab.kind, tab.title])).toEqual([["note", expected[0]]]);
});

it("selects the application of a pasted ResourceManager link", () => {
  setState({ connections: [yarn, spark] });
  openPalette();
  search("http://y/cluster/app/application_1_0042");
  expect(labels()).toEqual(["application_1_0042"]);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(pendingAppSelection("y")).toBe("application_1_0042");
  expect(state.activeTab).toBe("conn:y");
});

it("tells that no connection can open a pasted address", () => {
  openPalette();
  search("s3a://unknown/sales");
  expect(screen.getByText("None of your connections can open this address.")).toBeTruthy();
  expect(screen.queryByText(/only after you open the connection/)).toBeNull();
});

it("opens the folder of a pasted link of the HDFS web page", () => {
  const hdfs = { id: "h", name: "warehouse", type: "hdfs", authType: "none", url: "http://nn:9870" } as Connection;
  setState({ connections: [hdfs] });
  openPalette();
  search("http://nn:9870/explorer.html#/data/raw");
  expect(labels()).toEqual(["/data/raw"]);
  const opened = vi.fn();
  render(() => { onFolderRequest("h", opened); return null; });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(opened).toHaveBeenCalledWith("/data/raw");
});

it("offers a pasted application ID in each service that can have it, one time", () => {
  setState("connections", [yarn, spark, kafka]);
  const id = "application_1766000000000_0042";
  openPalette();
  search(` ${id} `);
  expect(labels()).toEqual([id, id]);
  expect([...document.querySelectorAll(".palette-item .hint")].map((e) => e.textContent)).toEqual(["Open in cluster", "Open in history"]);
  fireEvent.click(screen.getByText("Open in cluster"));
  expect(pendingAppSelection("y")).toBe(id);
  expect(state.activeTab).toBe("conn:y");

  queryClient.setQueryData(["y", "yarn.applications", {}], [{ id, name: "nightly" }]);
  setPaletteOpen(true);
  search(id);
  expect(labels()).toEqual(["nightly", id]);
});

it.each(["Sales.Orders", "`sales`.`orders`", "spark_catalog.sales.orders"])("opens the table with the full name %s", (name) => {
  setState("connections", [catalog("hive")]);
  queryClient.setQueryData(["t", "hive.databases", {}], ["default", "sales"]);
  const selected = vi.fn();
  render(() => { onTableSelection("t", selected); return null; });
  openPalette();
  search(name);
  expect(labels()).toEqual(["sales.orders"]);
  fireEvent.click(screen.getByText("Open in catalog"));
  expect(selected.mock.calls).toEqual([["sales", "orders"]]);
});

it("does not take a file name for a table when no catalog has this database", () => {
  setState("connections", [catalog("hive")]);
  queryClient.setQueryData(["t", "hive.databases", {}], ["default", "sales"]);
  openPalette();
  search("notes.txt");
  expect(labels()).toEqual([]);
});

it("keeps the focus in the search field when the user presses Tab", () => {
  openPalette();
  // An event that is not cancelled moves the focus to the window behind the palette.
  expect(fireEvent.keyDown(screen.getByRole("combobox"), { key: "Tab" })).toBe(false);
});
