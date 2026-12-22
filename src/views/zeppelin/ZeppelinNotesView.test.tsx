// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import type { Connection } from "../../connections/types";
import { setState, state } from "../../store";
import { queryClient } from "../spark/query";
import ZeppelinNotesView from "./ZeppelinNotesView";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

const conn: Connection = { id: "z", name: "Zeppelin", type: "zeppelin", url: "http://z", authType: "none" };

beforeEach(() => {
  cleanup();
  queryClient.clear();
  setState({ tabs: [], activeTab: null });
  call.mockReset().mockImplementation(async (method: string) => (method === "zeppelin.note.create" ? "new-id"
    : [{ id: "1", path: "/sales/daily" }, { id: "2", path: "/ops/check" }]));
  render(() => <><ZeppelinNotesView conn={conn} tabKey="t" /><DialogHost /></>);
});

it("filters the notes and opens the selected note with Enter", async () => {
  await screen.findByText("/ops/check");
  fireEvent.input(screen.getByPlaceholderText("Filter notes"), { target: { value: "sales" } });
  await waitFor(() => expect(screen.queryByText("/ops/check")).toBeNull());
  fireEvent.click(screen.getByText("/sales/daily"));
  fireEvent.keyDown(document.querySelector("table")!, { key: "Enter" });
  expect(state.tabs.map((tab) => tab.noteId)).toEqual(["1"]);
});

it("creates a note in a folder and opens it", async () => {
  fireEvent.click(await screen.findByText("New note"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: "sales/weekly" } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Create")!);
  await waitFor(() => expect(state.tabs.map((tab) => [tab.noteId, tab.title])).toEqual([["new-id", "weekly"]]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.create", expect.objectContaining({ path: "/sales/weekly" }), "z");
});
