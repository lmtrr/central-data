// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import type { Connection, ConnectionType } from "./connections/types";
import { removeConnection } from "./connections/changes";
import { flushState, state } from "./store";
import { queryClient } from "./views/spark/query";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./sidecar", () => ({ callSidecar: api }));

const DETAILS: Record<ConnectionType, Partial<Connection>> = {
  "spark-history": {}, "spark-master": {}, yarn: {}, flink: {}, hdfs: {}, zeppelin: {},
  sftp: { sftp: { sshHost: "host" } }, local: { local: { folder: "/tmp" } }, hive: { hive: { uri: "thrift://host:9083" } },
  glue: { glue: { region: "eu-west-1" } }, emr: { emr: { region: "eu-west-1" } },
  kafka: { kafka: { bootstrapServers: "host:9092" } }, s3: { s3: { region: "eu-west-1", bucket: "logs" } },
  azure: { username: "account", azure: { container: "logs" } },
};

beforeEach(() => { api.mockRejectedValue("HTTP 500"); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it.each(Object.keys(DETAILS) as ConnectionType[])("removes a %s connection while its tab is open", async (type) => {
  store.get.mockResolvedValue({
    connections: [{ id: "c1", name: "Mine", type, url: "http://host:1", authType: "none", ...DETAILS[type] }],
    activeTab: "conn:c1", tabs: [{ key: "conn:c1", kind: "connection", title: "Mine", connectionType: type }],
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const { container } = render(() => <App />);
  await waitFor(() => expect(container.querySelector(".editor-pane.active")?.textContent).toContain("HTTP 500"));

  expect(() => removeConnection("c1")).not.toThrow();

  await flushState();
  expect(state.tabs).toEqual([]);
  expect(container.querySelector(".editor-pane")).toBeNull();
  expect(store.set).toHaveBeenLastCalledWith("state", expect.objectContaining({ connections: [], tabs: [] }));
  expect(logged).not.toHaveBeenCalled();
});
