// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { fallbackMenu } from "../../contextmenu";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => { cleanup(); queryClient.clear(); localStorage.clear(); api.mockReset(); });

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const prose = (config: object, results: object | null = { code: "SUCCESS", msg: [{ type: "TEXT", data: "Formatted" }] }) =>
  ({ id: "a", status: "FINISHED", text: "%md\nSource", dateFinished: "2026-12-25T10:00:00", config, results });

async function open(cell: ReturnType<typeof prose>) {
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [cell] };
    if (method === "zeppelin.live.open") return { sessionId: "s" };
    if (method === "zeppelin.paragraph.get") return cell;
    return null;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(ui.container.querySelector(".pblock")).not.toBeNull());
  const choose = (label: string) => {
    fireEvent.contextMenu(ui.container.querySelector(".para-menu-btn")!);
    fallbackMenu()!.items.find(item => item.label === label)!.onClick!();
  };
  const saved = () => api.mock.calls.filter(([method]) => method === "zeppelin.paragraph.config").map(([, params]) => params.config);
  return { ui, choose, saved, code: () => ui.container.querySelector(".code-editor") };
}

it("hides the code of a cell that hides it in Zeppelin, and shows it after a double-click without a change of the note", async () => {
  const { ui, code, saved } = await open(prose({ editorHide: true }));
  expect(code()).toBeNull();
  fireEvent.dblClick(ui.getByText("Formatted"));
  await waitFor(() => expect(code()).not.toBeNull());
  expect(saved()).toEqual([]);
});

it("saves the choice of the cell menu in the note", async () => {
  const { choose, code, saved } = await open(prose({ colWidth: 6 }));
  choose("Hide Code");
  expect(code()).toBeNull();
  await waitFor(() => expect(saved()).toEqual([{ colWidth: 6, editorHide: true }]));
  choose("Show Code");
  await waitFor(() => expect(saved()[1]).toEqual({ colWidth: 6, editorHide: false }));
  expect(code()).not.toBeNull();
});

it("offers the hidden code of a cell without an output", async () => {
  const { ui, code } = await open(prose({ editorHide: true }, null));
  expect(code()).toBeNull();
  fireEvent.click(ui.getByText("Show code"));
  expect(code()).not.toBeNull();
});

it("shows the code in the copy of a cell with visible code", async () => {
  const { ui, choose, code } = await open(prose({ editorHide: true }));
  fireEvent.dblClick(ui.getByText("Formatted"));
  await waitFor(() => expect(code()).not.toBeNull());
  choose("Duplicate Cell");
  await waitFor(() => expect(api.mock.calls.find(([method]) => method === "zeppelin.paragraph.add")?.[1].config).toMatchObject({ editorHide: false }));
});
