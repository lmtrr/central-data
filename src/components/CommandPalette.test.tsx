// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { pendingAppSelection, setState, state } from "../store";
import { queryClient } from "../views/spark/query";
import CommandPalette, { rankItems, setPaletteOpen } from "./CommandPalette";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));

const zeppelin: Connection = { id: "z", name: "lab", type: "zeppelin", url: "http://z", authType: "none" };
const spark: Connection = { id: "s", name: "history", type: "spark-history", url: "http://s", authType: "none" };
const yarn: Connection = { id: "y", name: "cluster", type: "yarn", url: "http://y", authType: "none" };
const master: Connection = { id: "m", name: "standalone", type: "spark-master", url: "http://m", authType: "none" };
const emr = { id: "e", name: "aws", type: "emr", authType: "none", emr: { region: "us-east-1" } } as Connection;
const NOTES_KEY = ["z", "zeppelin.notes"];

beforeEach(() => {
  call.mockReset();
  setState({ connections: [zeppelin, spark], tabs: [], activeTab: null });
});

afterEach(() => {
  setPaletteOpen(false);
  cleanup();
  queryClient.clear();
});

const item = (label: string) => ({ label, hint: "Command" });
const labels = () => [...document.querySelectorAll(".palette-item span:first-child")].map((e) => e.textContent);

function openPalette() {
  render(() => <CommandPalette />);
  setPaletteOpen("search");
}

function search(text: string) {
  fireEvent.input(screen.getByRole("combobox"), { target: { value: text } });
}

it("puts the start of a name before the start of a word, a part of a word and loose letters", () => {
  const items = ["Show past runs", "Unsparked", "Daily Spark", "Spark prod", "Refresh"].map(item);
  expect(rankItems(items, "spa").map((i) => i.label)).toEqual(["Spark prod", "Daily Spark", "Unsparked", "Show past runs"]);
});

it.each(["venue", "finance"])("finds a cached note by '%s' and opens it without a sidecar call", (text) => {
  queryClient.setQueryData(NOTES_KEY, [{ id: "n1", name: "Revenue", path: "/finance/Revenue" }]);
  openPalette();
  search(text);
  expect(screen.getByText("Note · finance · lab")).toBeTruthy();
  fireEvent.click(screen.getByText("Revenue"));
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
  fireEvent.click(screen.getByText("Hourly load"));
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
  fireEvent.click(screen.getByText("Nightly j-2"));
  expect(state.activeTab).toBe("conn:e");
  expect(pendingAppSelection("e")).toBe("j-2");
  expect(call).not.toHaveBeenCalled();
});

it("does not show the YARN applications of a disabled connection", () => {
  setState("connections", [{ ...yarn, enabled: false }]);
  queryClient.setQueryData(["y", "yarn.applications", {}], [{ id: "application_1_1", name: "Hourly load" }]);
  openPalette();
  search("hourly");
  expect(labels()).toEqual([]);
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
