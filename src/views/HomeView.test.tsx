// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EDIT_CONNECTION_EVENT, OPEN_CONNECTION_MENU_EVENT } from "../addConnection";
import type { Connection } from "../connections/types";
import { fallbackMenu } from "../contextmenu";
import type { OpenTab } from "../openTab";
import { setState, state } from "../store";
import HomeView from "./HomeView";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) },
}));

const connection = (id: string, over: Partial<Connection> = {}): Connection =>
  ({ id, name: id, type: "yarn", url: `http://${id}:8088`, authType: "none", ...over });

beforeEach(() => { setState({ connections: [], groups: [], tabs: [], activeTab: null, settings: {}, sidebarVisible: true }); });
afterEach(cleanup);

const names = (region: string) =>
  [...screen.getByRole("region", { name: region }).querySelectorAll(".conn-name-text")].map((e) => e.textContent);

it.each([
  ["Add connection", undefined],
  ["Kafka", "kafka"],
  ["AWS S3", "s3"],
])("asks for the connection dialog from '%s' when there are no connections", async (name, menuId) => {
  render(() => <HomeView />);
  const request = new Promise<Event>((resolve) => window.addEventListener(OPEN_CONNECTION_MENU_EVENT, resolve, { once: true }));
  fireEvent.click(screen.getByRole("button", { name }));
  expect((await request as CustomEvent).detail.menuId).toBe(menuId);
});

it("offers eight services and the import only without connections", () => {
  render(() => <HomeView />);
  expect(document.querySelectorAll(".service-list button")).toHaveLength(8);
  expect(screen.getByText("Import connections")).toBeTruthy();
  setState("connections", [connection("a")]);
  expect(screen.queryByText("Services")).toBeNull();
  expect(screen.queryByText("Import connections")).toBeNull();
});

it("shows the recent connections that still exist, and no section without them", () => {
  setState("connections", [connection("a"), connection("b")]);
  render(() => <HomeView />);
  expect(screen.queryByRole("region", { name: "Recent connections" })).toBeNull();
  setState("settings", { recentConnections: ["b", "gone", "a"] });
  expect(names("Recent connections")).toEqual(["b", "a"]);
});

it("shows the connections in the groups and in the order of the tree", () => {
  setState({
    connections: [connection("z", { groupId: "eu" }), connection("y"), connection("c", { groupId: "eu" }), connection("b")],
    groups: [{ id: "prod", name: "Prod" }, { id: "eu", name: "EU", parentId: "prod" }],
  });
  render(() => <HomeView />);
  expect(names("All connections")).toEqual(["y", "b", "z", "c"]);
  expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Prod / EU"]);
  setState("settings", { connectionSort: "name" });
  expect(names("All connections")).toEqual(["b", "y", "c", "z"]);
});

it.each<[Partial<Connection>, string]>([
  [{ url: "https://admin:secret@rm.example.com:8090/ui" }, "Hadoop YARN · rm.example.com:8090"],
  [{ type: "kafka", kafka: { bootstrapServers: "b1:9092,b2:9092" } }, "Kafka · b1:9092"],
  [{ type: "hive", hive: { uri: "thrift://meta:9083" } }, "Hive Metastore · meta:9083"],
  [{ type: "sftp", sftp: { sshHost: "admin@files" } }, "SFTP · files"],
  [{ type: "glue", glue: { region: "eu-west-1" } }, "AWS Glue · eu-west-1"],
  [{ type: "local", local: { folder: "/data" } }, "Local · /data"],
  [{ url: undefined }, "Hadoop YARN"],
  [{ type: "kafka", kafka: {} } as Partial<Connection>, "Kafka"],
  [{ type: "hive", hive: {} } as Partial<Connection>, "Hive Metastore"],
  [{ type: "sftp", sftp: {} } as Partial<Connection>, "SFTP"],
])("shows the service and a short address without a login: %o", (over, text) => {
  setState("connections", [connection("a", over)]);
  render(() => <HomeView />);
  const cells = [".conn-service", ".conn-address"].map((cell) => document.querySelector(cell)!.textContent);
  expect(cells.filter(Boolean).join(" · ")).toBe(text);
});

it("marks a disabled connection, and opens a connection with a click", () => {
  setState("connections", [connection("a"), connection("b", { enabled: false })]);
  render(() => <HomeView />);
  expect(within(screen.getByRole("button", { name: /^b/ })).getByText("Disabled")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^a/ }));
  expect(state.activeTab).toBe("conn:a");
});

it("offers the check only when a connection is enabled", () => {
  setState("connections", [connection("a", { enabled: false }), connection("b", { enabled: false })]);
  render(() => <HomeView />);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check connections" });
  expect(button.disabled).toBe(true);
  setState("connections", 1, "enabled", true);
  expect(button.disabled).toBe(false);
});

it("shows the state of each connection after a click on 'Check connections', and starts no check by itself", async () => {
  const answers: Record<string, { resolve: (value: unknown) => void; reject: (reason: string) => void }> = {};
  call.mockReset();
  call.mockImplementation((_method: string, _params: unknown, id: string) =>
    new Promise((resolve, reject) => { answers[id] = { resolve, reject }; }));
  setState("connections", [connection("good"), connection("bad"), connection("off", { enabled: false })]);
  render(() => <HomeView />);
  const cells = () => [...document.querySelectorAll<HTMLElement>(".conn-row .conn-status")];
  const texts = () => cells().map((cell) => cell.textContent);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check connections" });
  expect(texts()).toEqual(["", "", ""]);
  expect(call).not.toHaveBeenCalled();

  fireEvent.click(button);
  expect(texts()).toEqual(["Checking…", "Checking…", ""]);
  expect(button.disabled).toBe(true);

  await waitFor(() => expect(Object.keys(answers)).toEqual(["good", "bad"]));
  answers.good.resolve({ resourceManagerVersion: "3.3.6" });
  answers.bad.reject("-32000: Connection refused");
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(texts()).toEqual(["Connected. Hadoop YARN 3.3.6", "-32000: Connection refused", ""]);
  expect(cells()[1].title).toBe("-32000: Connection refused");
  expect(cells().map((cell) => cell.querySelector(".status-icon")?.classList[1])).toEqual(["success", "error", undefined]);
});

const zeppelin = connection("lab", { type: "zeppelin" });
const note: OpenTab =
  { key: "note:lab:n1", kind: "note", title: "Revenue", connectionType: "zeppelin", connectionId: "lab", noteId: "n1" };
const file: OpenTab = { key: "file:/Users/me/data/a.csv", kind: "file", title: "a.csv", filePath: "/Users/me/data/a.csv" };
const RECENT_ITEMS = "Recent notes and files";

it("shows the recent notes and files between the recent connections and all connections", () => {
  setState({ connections: [zeppelin], settings: { recentConnections: ["lab"], recentItems: [note, file] } });
  render(() => <HomeView />);
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent))
    .toEqual(["Recent connections", RECENT_ITEMS, "All connections"]);
  const rows = [...screen.getByRole("region", { name: RECENT_ITEMS }).querySelectorAll(".conn-row")];
  expect(rows.map((row) => [".conn-name-text", ".conn-service", ".conn-location"].map((cell) => row.querySelector(cell)!.textContent)))
    .toEqual([["Revenue", "Note", "lab"], ["a.csv", "File", "/Users/me/data"]]);
});

it.each([note, file])("opens a recent $kind with a click", (item) => {
  setState({ connections: [zeppelin], settings: { recentItems: [note, file] } });
  render(() => <HomeView />);
  fireEvent.click(within(screen.getByRole("region", { name: RECENT_ITEMS })).getByText(item.title));
  expect(state.activeTab).toBe(item.key);
  expect(state.tabs).toEqual([item]);
});

it("removes one recent item with its menu", () => {
  setState({ connections: [zeppelin], settings: { recentItems: [note, file] } });
  render(() => <HomeView />);
  fireEvent.contextMenu(within(screen.getByRole("region", { name: RECENT_ITEMS })).getByText("Revenue"));
  fallbackMenu()!.items.find((item) => item.label === "Remove from Recent")!.onClick!();
  expect(names(RECENT_ITEMS)).toEqual(["a.csv"]);
});

it("removes the section of the recent notes and files with 'Clear'", () => {
  setState({ connections: [zeppelin], settings: { recentItems: [note] } });
  render(() => <HomeView />);
  expect(screen.getByRole("heading", { name: "All connections" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear recent notes and files" }));
  expect(screen.queryByRole("region", { name: RECENT_ITEMS })).toBeNull();
  expect(screen.getByRole("heading", { name: "All connections" }).className).toBe("visually-hidden");
});

it("shows the recent files below the services when there are no connections", () => {
  render(() => <HomeView />);
  expect(screen.queryByRole("region", { name: RECENT_ITEMS })).toBeNull();
  setState("settings", { recentItems: [file] });
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Services", RECENT_ITEMS]);
  expect(names(RECENT_ITEMS)).toEqual(["a.csv"]);
});

it("edits and tests a connection from the menu of its row", async () => {
  setState("connections", [connection("a"), connection("b")]);
  call.mockResolvedValue({});
  render(() => <HomeView />);
  fireEvent.contextMenu(within(screen.getByRole("region", { name: "All connections" })).getByText("b"));
  const choose = (label: string) => fallbackMenu()!.items.find((item) => item.label === label)!.onClick!();
  const edited = new Promise<Event>((resolve) => window.addEventListener(EDIT_CONNECTION_EVENT, resolve, { once: true }));
  choose("Edit Connection…");
  expect((await edited as CustomEvent).detail).toBe("b");
  choose("Test Connection");
  await waitFor(() => expect(document.querySelectorAll(".conn-status-text")).toHaveLength(1));
});
