// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OPEN_CONNECTION_MENU_EVENT } from "../addConnection";
import type { Connection } from "../connections/types";
import { setState, state } from "../store";
import HomeView from "./HomeView";

vi.mock("../sidecar", () => ({ callSidecar: async () => null }));

const connection = (id: string, over: Partial<Connection> = {}): Connection =>
  ({ id, name: id, type: "yarn", url: `http://${id}:8088`, authType: "none", ...over });

beforeEach(() => setState({ connections: [], groups: [], tabs: [], activeTab: null, settings: {}, sidebarVisible: true }));
afterEach(cleanup);

const names = (region: string) =>
  [...screen.getByRole("region", { name: region }).querySelectorAll(".conn-name-text")].map((e) => e.textContent);

it.each([
  ["Add connection", null],
  ["Kafka", "kafka"],
  ["AWS S3", "s3"],
])("asks for the connection dialog from '%s' when there are no connections", async (name, menuId) => {
  render(() => <HomeView />);
  const request = new Promise<Event>((resolve) => window.addEventListener(OPEN_CONNECTION_MENU_EVENT, resolve, { once: true }));
  fireEvent.click(screen.getByRole("button", { name }));
  expect((await request as CustomEvent).detail).toBe(menuId);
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
  expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
  setState("settings", { recentConnections: ["b", "gone", "a"] });
  expect(names("Recent")).toEqual(["b", "a"]);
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
