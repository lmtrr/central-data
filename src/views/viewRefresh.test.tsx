// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { Component } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { requestRefresh } from "../refresh";
import EmrView from "./EmrView";
import HiveView from "./HiveView";
import KafkaView from "./KafkaView";
import ObjectStoreView from "./ObjectStoreView";
import { queryClient } from "./spark/query";
import SparkMasterView from "./SparkMasterView";
import ZeppelinNotesView from "./zeppelin/ZeppelinNotesView";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => { cleanup(); queryClient.clear(); call.mockReset(); });

const conn = {
  id: "c", name: "c", type: "hive", url: "http://localhost", authType: "none",
  hive: { uri: "thrift://localhost:9083" }, kafka: { bootstrapServers: "localhost:9092" }, s3: { bucket: "b", region: "r" },
} as Connection;
const methods = () => call.mock.calls.map(([method]) => method);

it.each<[string, Component<{ conn: Connection; tabKey: string }>]>([
  ["hive.databases", HiveView],
  ["emr.clusters", EmrView],
  ["sparkMaster.state", SparkMasterView],
  ["kafka.topics", KafkaView],
  ["s3.list", ObjectStoreView],
  ["zeppelin.notes", ZeppelinNotesView],
])("reads %s again when the user refreshes the tab", async (method, View) => {
  const pages: Record<string, unknown> = {
    "s3.list": { folders: [], objects: [], nextToken: null },
    "sparkMaster.state": { workers: [], applications: [], drivers: [] },
    "emr.clusters": { clusters: [], marker: null },
  };
  call.mockResolvedValue(pages[method] ?? []);
  const type = method.split(".")[0] as Connection["type"];
  render(() => <View conn={{ ...conn, type }} tabKey="conn:c" />);
  await waitFor(() => expect(methods()).toContain(method));
  await new Promise(resolve => setTimeout(resolve, 0));
  call.mockClear();
  requestRefresh("conn:c");
  await waitFor(() => expect(methods()).toEqual([method]));
});

it("reads the tables of the selected Hive database again on a refresh", async () => {
  call.mockImplementation(async method => method === "hive.databases" ? ["sales"] : ["orders"]);
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("sales"));
  await waitFor(() => expect(methods()).toContain("hive.tables"));
  await new Promise(resolve => setTimeout(resolve, 0));
  call.mockClear();
  requestRefresh("conn:c");
  await waitFor(() => expect(methods().sort()).toEqual(["hive.databases", "hive.tables"]));
});
