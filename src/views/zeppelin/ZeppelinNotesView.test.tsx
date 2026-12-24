// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import { resolveDialog } from "../../dialogs";
import { headerActions } from "../../breadcrumb";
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
  resolveDialog(null);
  queryClient.clear();
  setState({ tabs: [], activeTab: null });
  call.mockReset().mockImplementation(async (method: string) => (method === "zeppelin.note.create" ? "new-id"
    : [{ id: "1", path: "/sales/daily" }, { id: "2", path: "/ops/check" }]));
  render(() => <><ZeppelinNotesView conn={conn} tabKey="t" /><DialogHost /></>);
});

it("shows the name and the folder, filters by the full path, and opens the selected note with Enter", async () => {
  await screen.findByText("check");
  expect(screen.getByText("/ops")).toBeTruthy();
  fireEvent.input(screen.getByPlaceholderText("Filter notes"), { target: { value: "sales/da" } });
  await waitFor(() => expect(screen.queryByText("check")).toBeNull());
  fireEvent.click(screen.getByText("daily"));
  fireEvent.keyDown(document.querySelector("table")!, { key: "Enter" });
  expect(state.tabs.map((tab) => tab.noteId)).toEqual(["1"]);
});

it("reads the notes again with the button in the header", async () => {
  await screen.findByText("check");
  setState({ activeTab: "t" });
  render(() => <>{headerActions()}</>);
  fireEvent.click(screen.getByTitle("Refresh (⌘R)"));
  await waitFor(() => expect(call.mock.calls.filter(([method]) => method !== "zeppelin.note.create")).toHaveLength(2));
});

it("shows the search of declarations only on request", async () => {
  await screen.findByText("check");
  expect(screen.queryByText("Index 2 notes")).toBeNull();
  fireEvent.click(screen.getByText("Search declarations"));
  expect(screen.getByText("Index 2 notes")).toBeTruthy();
});

it("creates a note in a folder and opens it", async () => {
  fireEvent.click(await screen.findByText("New note"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: "sales/weekly" } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Create")!);
  await waitFor(() => expect(state.tabs.map((tab) => [tab.noteId, tab.title])).toEqual([["new-id", "weekly"]]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.create", expect.objectContaining({ path: "/sales/weekly" }), "z");
});

it("asks for a name when the name of a new note is empty", async () => {
  fireEvent.click(await screen.findByText("New note"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: " / " } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Create")!);
  expect(screen.getByRole("alert").textContent).toBe("Enter a name for the note.");
});
