// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PopupMenu from "../components/PopupMenu";
import type { Connection } from "../connections/types";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { dropTargetOf } from "../dragdrop";
import FileSystemView from "./FileSystemView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn(async () => null));
const revealItemInDir = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir }));

const HOME = "/Users/me";
const LAST_ROW_LIMIT = 5000;
const local = (folder?: string): Connection =>
  ({ id: "l", name: "l", type: "local", authType: "none", local: folder ? { folder } : undefined });
const file = (pathSuffix: string) => ({ pathSuffix, path: `${HOME}/${pathSuffix}`, type: "FILE", length: 5 });
const cell = (name: string) => screen.findByText(name, { selector: "td" });

beforeEach(() => {
  call.mockImplementation(async (method: string, params: { folder?: string; limit?: number }) => {
    if (method === "local.home") return { path: params.folder ?? HOME };
    if (method === "local.list") return [file("a.csv"), file("app.bin")];
    if (method === "local.read") return { bytes: 5, binary: true, text: "" };
    return { schema: [{ name: "id" }], rows: Array.from({ length: params.limit ?? 0 }, (_, i) => [`row-${i}`]) };
  });
});
afterEach(() => { cleanup(); setFallbackMenu(null); queryClient.clear(); vi.clearAllMocks(); });

function show(conn = local()) {
  render(() => (
    <>
      <FileSystemView conn={conn} service="local" tabKey="conn:l" />
      {fallbackMenu() && <PopupMenu {...fallbackMenu()!} onClose={() => setFallbackMenu(null)} />}
    </>
  ));
}

it("has no action that changes or copies files, and is no drop target", async () => {
  show();
  const row = await cell("a.csv");
  expect(dropTargetOf(row)).toBeNull();
  expect(row.closest("[draggable=true]")).toBeNull();
  fireEvent.click(row);
  await screen.findByText("Copy path");
  fireEvent.contextMenu(row);
  await screen.findByText("Copy Path");
  for (const action of [/^Upload/, /^New folder/, /^Download/, /^Rename/, /^Change Permission/, /^Delete/]) {
    expect(screen.queryByText(action)).toBeNull();
  }
});

it("shows an item in Finder", async () => {
  show();
  fireEvent.contextMenu(await cell("a.csv"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show in Finder" }));
  expect(revealItemInDir).toHaveBeenCalledWith(`${HOME}/a.csv`);
});

it("opens the new start folder after a change of the connection", async () => {
  show(local("/old"));
  await cell("a.csv");
  cleanup();
  show(local("/new"));
  await cell("a.csv");
  const listed = call.mock.calls.filter(([method]) => method === "local.list").map(([, params]) => params.path);
  expect(listed).toEqual(["/old", "/new"]);
});

it("does not tell the user to download a local file", async () => {
  show();
  fireEvent.click(await cell("app.bin"));
  await screen.findByText("This is a binary file. Open the file in a different app to see its content.");
  fireEvent.click(await cell("a.csv"));
  const lastLimit = () => call.mock.calls.filter(([method]) => method === "local.preview").at(-1)?.[1].limit;
  while (lastLimit() !== LAST_ROW_LIMIT) {
    const before = lastLimit();
    fireEvent.click(await screen.findByText("Show more"));
    await waitFor(() => expect(lastLimit()).not.toBe(before));
  }
  await screen.findByText("The first 5,000 rows are shown. Open the file in a different app to see all rows.");
});
