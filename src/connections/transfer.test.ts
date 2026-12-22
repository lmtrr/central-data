import { beforeEach, expect, it, vi } from "vitest";
import { setState, state } from "../store";
import { exportConnections, importConnections, parseConnections, serializeConnections } from "./transfer";
import type { Connection } from "./types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const spark: Connection = { id: "a", name: "Prod", type: "spark-history", url: "http://spark:18080", authType: "none", groupId: "g" };
const group = { id: "g", name: "Team" };
beforeEach(() => { setState({ connections: [], groups: [] }); invoke.mockReset(); });

it("moves connections and groups to a second Mac", async () => {
  setState({ connections: [spark], groups: [group] });
  invoke.mockResolvedValueOnce(true);
  await exportConnections();
  const { text } = invoke.mock.calls[0][1];

  setState({ connections: [], groups: [] });
  invoke.mockResolvedValueOnce(text);
  expect(await importConnections()).toBe(1);
  expect(state.connections).toEqual([{ ...spark, enabled: true }]);
  expect(state.groups).toEqual([group]);
});

it("keeps a connection that is already in the app", async () => {
  invoke.mockResolvedValue(serializeConnections({ connections: [{ ...spark, name: "Old name" }], groups: [group] }));
  setState({ connections: [spark], groups: [group] });
  expect(await importConnections()).toBe(0);
  expect(state.connections).toEqual([spark]);
  expect(state.groups).toEqual([group]);
});

it("writes no secret to the file", () => {
  const leaky = { ...spark, url: "http://me:hidden@spark:18080", password: "hidden" } as Connection;
  expect(serializeConnections({ connections: [leaky], groups: [] })).not.toContain("hidden");
});

it.each([
  ["text that is not JSON", "{"],
  ["a file of a different app", "{}"],
  ["a later version", JSON.stringify({ format: "central-data-connections", version: 2, connections: [], groups: [] })],
  ["an unknown connection type", JSON.stringify({ format: "central-data-connections", version: 1, groups: [], connections: [{ ...spark, type: "ftp" }] })],
])("refuses %s", (_, text) => expect(() => parseConnections(text)).toThrow());
