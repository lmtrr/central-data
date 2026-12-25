import { beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { recentItems } from "../recentItems";
import { setState, state } from "../store";
import { openTab } from "../tabs";
import { openNote, updateNoteTabs } from "./noteList";

vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) } }));

const connection = (id: string): Connection => ({ id, name: id, type: "zeppelin", authType: "none" });
const note = (id: string) => ({ id, name: id, path: `/${id}` });
const recentTitles = () => recentItems().map((item) => item.title);

beforeEach(() => {
  setState({ connections: [connection("z"), connection("y")], tabs: [], activeTab: null, settings: {} });
  for (const id of ["kept", "gone"]) openNote(connection("z"), note(id));
  openNote(connection("y"), note("other"));
  openTab({ key: "file:/a", kind: "file", title: "a", filePath: "/a" });
});

it("removes the recent notes that the server does not have now, and keeps their open tabs", () => {
  updateNoteTabs("z", [note("kept")]);
  expect(recentTitles()).toEqual(["a", "other", "kept"]);
  expect(state.tabs.map((tab) => tab.title)).toEqual(["kept", "gone", "other", "a"]);
});

it("keeps the recent notes when the list is empty", () => {
  updateNoteTabs("z", []);
  expect(recentTitles()).toEqual(["a", "other", "gone", "kept"]);
});
