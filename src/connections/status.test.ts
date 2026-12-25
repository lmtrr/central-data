// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { removeConnection, upsertConnection } from "./changes";
import { setState } from "../store";
import { clearMessages, messages, tasks } from "../status";
import { checkConnection, checkConnections, connectionCheck, forgetCheck, isChecking, markReachable } from "./status";
import type { Connection } from "./types";

interface Test { id: string; url: string; succeed: (version: string) => void; fail: (reason: string) => void }

const { tests } = vi.hoisted(() => ({ tests: [] as Test[] }));
vi.mock("../sidecar", () => ({
  callSidecar: (_method: string, params: { url: string }, id: string) => new Promise((resolve, reject) => {
    tests.push({ id, url: params.url, succeed: (version) => resolve({ version }), fail: reject });
  }),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) },
}));

const connection = (id: string, over: Partial<Connection> = {}): Connection =>
  ({ id, name: `Name ${id}`, type: "zeppelin", url: `http://${id}:8080`, authType: "none", ...over });
const useConnections = (...connections: Connection[]) => setState("connections", connections);
const ids = (count: number) => Array.from({ length: count }, (_, i) => `c${i + 1}`);
const settle = () => new Promise((resolve) => setTimeout(resolve));
const shownMessages = () => messages().map(({ kind, text }) => [kind, text]);
const startedIds = () => tests.map(({ id }) => id);

beforeEach(() => {
  ids(12).forEach(forgetCheck);
  tests.length = 0;
  clearMessages();
  setState({ connections: [], groups: [], tabs: [], activeTab: null, settings: {} });
});

it("shows the state and one message for the check of one connection", async () => {
  useConnections(connection("c1"));
  expect(connectionCheck("c1")).toBeUndefined();
  void checkConnection("c1");
  expect(connectionCheck("c1")).toMatchObject({ state: "running", text: "Checking…" });
  expect(isChecking()).toBe(true);
  tests[0].succeed("0.11");
  await settle();
  expect(connectionCheck("c1")).toMatchObject({ state: "success", text: "Connected. Zeppelin 0.11" });
  expect(isChecking()).toBe(false);

  void checkConnection("c1");
  tests[1].fail("no route");
  await settle();
  expect(connectionCheck("c1")).toMatchObject({ state: "error", text: "no route" });
  expect(shownMessages()).toEqual([["success", "Connected. Zeppelin 0.11"], ["error", "no route"]]);
});

it("skips a disabled and a missing connection", async () => {
  useConnections(connection("c1", { enabled: false }));
  await checkConnection("c1");
  await checkConnections(["c1", "gone"]);
  expect(tests).toEqual([]);
  expect(connectionCheck("c1")).toBeUndefined();
  expect(messages()).toEqual([]);
});

it("does not start a second check of a connection while one runs", async () => {
  useConnections(connection("c1"), connection("c2"));
  void checkConnection("c1");
  void checkConnection("c1");
  void checkConnections(["c1", "c2"]);
  void checkConnections(["c1", "c2"]);
  await settle();
  expect(startedIds()).toEqual(["c1", "c2"]);
  tests.forEach((test) => test.succeed("1"));
  await settle();
});

it("runs at most 4 tests at the same time, also for two groups, and shows the progress", async () => {
  useConnections(...ids(12).map((id) => connection(id)));
  void checkConnections(ids(6));
  void checkConnections(ids(12).slice(6));
  await settle();
  expect(tests).toHaveLength(4);
  expect(tasks().map(({ label, progress }) => [label, progress])).toEqual([
    ["Checking 6 connections…", 0], ["Checking 6 connections…", 0],
  ]);
  tests[0].succeed("1");
  tests[1].fail("down");
  tests[2].succeed("1");
  await settle();
  expect(tests).toHaveLength(7);
  expect(tasks()[0].progress).toBe(0.5);
  for (let i = 3; i < 12; i++) {
    tests[i].succeed("1");
    await settle();
  }
  expect(startedIds()).toEqual(ids(12));
  expect(tasks()).toEqual([]);
});

it.each<[string, number, number[], [string, string]]>([
  ["all work", 12, [], ["success", "All 12 connections work."]],
  ["some fail", 12, [2, 5], ["error", "2 of 12 connections failed: Name c2, Name c5."]],
  ["many fail", 8, [1, 2, 3, 4, 5, 6, 7], ["error", "7 of 8 connections failed: Name c1, Name c2, Name c3, Name c4, Name c5 and 2 more."]],
  ["the only one works", 1, [], ["success", 'The connection "Name c1" works.']],
  ["the only one fails", 1, [1], ["error", 'The connection "Name c1" failed: down']],
])("shows one message for a check of several connections: %s", async (_case, count, failing, message) => {
  useConnections(...ids(count).map((id) => connection(id)));
  const done = checkConnections(ids(count));
  for (let i = 0; i < count; i++) {
    await settle();
    if (failing.includes(i + 1)) tests[i].fail("down");
    else tests[i].succeed("1");
  }
  await done;
  expect(shownMessages()).toEqual([message]);
});

it("keeps the result of the newer test when the older test ends later", async () => {
  useConnections(connection("c1"));
  void checkConnection("c1");
  upsertConnection(connection("c1", { url: "http://new:8080" }));
  void checkConnection("c1");
  expect(tests.map(({ url }) => url)).toEqual(["http://c1:8080", "http://new:8080"]);
  tests[1].succeed("2");
  await settle();
  tests[0].fail("old server");
  await settle();
  expect(connectionCheck("c1")).toMatchObject({ state: "success", text: "Connected. Zeppelin 2" });
  expect(shownMessages()).toEqual([["success", "Connected. Zeppelin 2"]]);
});

it("starts a new test after an edit of only the password", async () => {
  useConnections(connection("c1"));
  void checkConnection("c1");
  forgetCheck("c1");
  void checkConnection("c1");
  tests[0].fail("old password");
  await settle();
  expect(connectionCheck("c1")?.state).toBe("running");
  tests[1].succeed("1");
  await settle();
  expect(connectionCheck("c1")?.state).toBe("success");
});

it.each<[string, () => void]>([
  ["edits", () => upsertConnection(connection("c1", { url: "http://new:8080" }))],
  ["disables", () => upsertConnection(connection("c1", { enabled: false }))],
  ["removes", () => removeConnection("c1")],
])("does not show the result when the user %s the connection during the test", async (_action, change) => {
  useConnections(connection("c1"), connection("c2"));
  const done = checkConnections(["c1", "c2"]);
  await settle();
  change();
  expect(connectionCheck("c1")).toBeUndefined();
  tests[0].fail("old");
  tests[1].succeed("1");
  await done;
  expect(connectionCheck("c1")).toBeUndefined();
  expect(shownMessages()).toEqual([["success", 'The connection "Name c2" works.']]);
});

it("does not test a connection that changes while it waits, and does not show it as running after that", async () => {
  useConnections(...ids(5).map((id) => connection(id)));
  const done = checkConnections(ids(5));
  await settle();
  upsertConnection(connection("c5", { enabled: false }));
  tests.forEach((test) => test.succeed("1"));
  await done;
  expect(startedIds()).toEqual(ids(4));
  upsertConnection(connection("c5", { enabled: true }));
  expect(connectionCheck("c5")).toBeUndefined();
});

it("keeps the result after a new name", async () => {
  useConnections(connection("c1"));
  void checkConnection("c1");
  tests[0].succeed("1");
  await settle();
  upsertConnection(connection("c1", { name: "Other" }));
  expect(connectionCheck("c1")?.state).toBe("success");
});

it("removes an old error when a view gets data, and does not add a result without an error", async () => {
  useConnections(connection("c1"), connection("c2"));
  void checkConnection("c1");
  tests[0].fail("down");
  await settle();
  markReachable("c1");
  markReachable("c2");
  expect(connectionCheck("c1")).toMatchObject({ state: "success", text: "Connected." });
  expect(connectionCheck("c2")).toBeUndefined();
});

it("gives the result of a running check also when a view gets data before it ends", async () => {
  useConnections(connection("c1"));
  void checkConnection("c1");
  markReachable("c1");
  expect(connectionCheck("c1")?.state).toBe("running");
  tests[0].fail("wrong password");
  await settle();
  expect(connectionCheck("c1")).toMatchObject({ state: "error", text: "wrong password" });
});
