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

it("does not read a file that the user only passes with the arrow keys", async () => {
  show();
  fireEvent.click(await cell("app.bin"));
  fireEvent.click(await cell("a.csv"));
  await screen.findByText("row-0");
  const read = call.mock.calls.filter(([method]) => method === "local.read" || method === "local.preview");
  expect(read.map(([, params]) => params.path)).toEqual([`${HOME}/a.csv`]);
});

it("does not repeat a request that failed", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "local.home") return { path: HOME };
    throw new Error("The sidecar stopped");
  });
  show();
  // The view shows an error only after the last try.
  await screen.findByText(/The sidecar stopped/, {}, { timeout: 3000 });
  expect(call.mock.calls.filter(([method]) => method === "local.list")).toHaveLength(1);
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
  await screen.findByText(`The first ${(5000).toLocaleString()} rows are shown. Open the file in a different app to see all rows.`);
});

it("opens a typed path that starts with ~ in the home folder, also with a different start folder", async () => {
  call.mockImplementation(async (method: string, params: { folder?: string }) =>
    (method === "local.home" ? { path: params.folder === "~" ? HOME : params.folder } : []));
  show(local("/data"));
  const path = await screen.findByDisplayValue("/data");
  fireEvent.input(path, { target: { value: "~/Downloads/" } });
  fireEvent.keyDown(path, { key: "Enter" });
  await waitFor(() => expect(call).toHaveBeenCalledWith("local.list", expect.objectContaining({ path: `${HOME}/Downloads` }), "l"));
});

it("offers only the copy of the paths for several items", async () => {
  show();
  fireEvent.click(await cell("a.csv"));
  fireEvent.click(await cell("app.bin"), { metaKey: true });
  fireEvent.contextMenu(await cell("app.bin"));
  await screen.findByText("Copy Paths");
  expect([...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent)).toEqual(["Copy Paths"]);
});

it("shows hidden files only when the user asks for them", async () => {
  call.mockImplementation(async (method: string) => method === "local.home" ? { path: HOME } : [file(".profile"), file("a.csv")]);
  show();
  await cell("a.csv");
  expect(screen.queryByText(".profile")).toBeNull();
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: ".pro" } });
  await cell(".profile");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "" } });
  await waitFor(() => expect(screen.queryByText(".profile")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Show hidden files" }));
  await cell(".profile");
  cleanup();
  show();
  await cell(".profile");
  fireEvent.click(screen.getByRole("button", { name: "Show hidden files" }));
  await waitFor(() => expect(screen.queryByText(".profile")).toBeNull());
});

it("tells that a folder has only hidden files", async () => {
  call.mockImplementation(async (method: string) => method === "local.home" ? { path: HOME } : [file(".profile")]);
  show();
  await screen.findByText("This folder has only hidden files");
});
