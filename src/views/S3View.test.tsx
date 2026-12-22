// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { Show } from "solid-js";
import BreadcrumbTrail from "../components/BreadcrumbTrail";
import PopupMenu from "../components/PopupMenu";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { openFolder, setState } from "../store";
import { queryClient } from "./spark/query";
import S3View, { normalizePrefix, parentPrefix } from "./S3View";

const call = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
const dragOut = vi.hoisted(() => vi.fn());
vi.mock("../dragout", () => ({ dragOut }));
const copyText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save }));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

const conn = {
  id: "c", name: "c", type: "s3", authType: "basic", username: "AKID", s3: { bucket: "b", region: "r" },
} as Connection;

const folder = (path: string) => ({ name: path.split("/").at(-2), path });
const object = (key: string, size = 5) =>
  ({ name: key.split("/").at(-1), key, size, lastModified: "2024-01-01T00:00:00Z", storageClass: "STANDARD" });
const page = (folders: unknown[], objects: unknown[], nextToken: string | null = null) => ({ folders, objects, nextToken });

type Params = Record<string, unknown>;
let answers: Record<string, (params: Params) => unknown>;
const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Params);
const show = () => render(() => <S3View conn={conn} tabKey="conn:c" />);
const pathInput = () => screen.getByLabelText("Path") as HTMLInputElement;

beforeEach(() => {
  answers = {
    "s3.list": ({ prefix }) => prefix === ""
      ? page([folder("data/")], [object("a.txt"), object("t.csv"), object("empty.txt", 0)])
      : page([], [object(`${prefix}inner.txt`)]),
    "s3.read": () => ({ offset: 0, bytes: 5, binary: false, text: "hello" }),
    "s3.preview": () => ({ schema: [{ name: "id" }], rows: [["row-1"]] }),
    "s3.download": () => ({ bytes: 5 }),
  };
  call.mockImplementation(async (method: string, params: Params) => answers[method](params));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); });

it("opens a folder above the current one from the header", async () => {
  setState({ activeTab: "conn:c" });
  render(() => <><BreadcrumbTrail /><S3View conn={conn} tabKey="conn:c" /></>);
  await screen.findByText("a.txt");
  fireEvent.input(pathInput(), { target: { value: "data/2024//01/" } });
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  expect(screen.queryByRole("button", { name: "01" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "2024" }));
  expect(pathInput().value).toBe("data/2024/");
  fireEvent.click(screen.getByRole("button", { name: "b" }));
  expect(pathInput().value).toBe("");
});

it("opens a requested folder in a new view and in an open view", async () => {
  openFolder(conn, "data/");
  show();
  await screen.findByText("inner.txt");
  expect(pathInput().value).toBe("data/");
  openFolder(conn, "data/2024/");
  await waitFor(() => expect(pathInput().value).toBe("data/2024/"));
});

it("opens a folder with a double-click and goes back with Up", async () => {
  show();
  fireEvent.dblClick(await screen.findByText("data"));
  await screen.findByText("inner.txt");
  expect(pathInput().value).toBe("data/");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ bucket: "b", region: "r", username: "AKID", prefix: "data/" });
  fireEvent.click(screen.getByTitle("Up"));
  await screen.findByText("a.txt");
  expect(pathInput().value).toBe("");
});

it("reads a typed path only after Enter", async () => {
  show();
  await screen.findByText("a.txt");
  fireEvent.input(pathInput(), { target: { value: "s3://b/logs" } });
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "a" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(callsOf("s3.list")).toHaveLength(1);
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  await screen.findByText("inner.txt");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ prefix: "logs/" });
});

it("filters the loaded items by name", async () => {
  show();
  await screen.findByText("a.txt");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "csv" } });
  await waitFor(() => expect(screen.queryByText("a.txt")).toBeNull());
  expect(screen.getByText("t.csv")).toBeTruthy();
});

it("shows that a list is partial and adds the next page", async () => {
  answers["s3.list"] = ({ continuationToken }) =>
    continuationToken === "next" ? page([], [object("second.txt")]) : page([], [object("first.txt")], "next");
  show();
  await screen.findByText("first.txt");
  expect(screen.getByText(/This list is partial. 1 items are loaded/)).toBeTruthy();
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("second.txt");
  expect(screen.getByText("first.txt")).toBeTruthy();
  expect(screen.queryByText("Load more")).toBeNull();
});

it("ignores a late answer for a folder that the user left", async () => {
  let answerSlow = (_page: unknown) => {};
  answers["s3.list"] = ({ prefix }) => prefix === "slow/"
    ? new Promise((resolve) => { answerSlow = resolve; })
    : page([folder("slow/")], [object("root.txt")]);
  show();
  fireEvent.dblClick(await screen.findByText("slow"));
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
  fireEvent.click(screen.getByTitle("Up"));
  await screen.findByText("root.txt");
  answerSlow(page([], [object("slow/late.txt")]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(screen.queryByText("late.txt")).toBeNull();
  expect(screen.getByText("root.txt")).toBeTruthy();
});

it("shows a text preview, a table preview, or a note for an empty object", async () => {
  show();
  fireEvent.click(await screen.findByText("a.txt"));
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("t.csv"));
  await screen.findByText("row-1");
  fireEvent.click(screen.getByText("empty.txt"));
  await screen.findByText("This object is empty.");
  expect(callsOf("s3.read").map((p) => p.key)).toEqual(["a.txt"]);
  expect(callsOf("s3.preview").map((p) => p.key)).toEqual(["t.csv"]);
});

it("reads only the last object when the arrow keys move the selection fast", async () => {
  answers["s3.list"] = () => page([], [object("1.txt"), object("2.txt"), object("3.txt")]);
  show();
  const first = await screen.findByText("1.txt");
  const table = first.closest("table")!;
  fireEvent.click(first);
  fireEvent.keyDown(table, { key: "ArrowDown" });
  fireEvent.keyDown(table, { key: "ArrowDown" });
  await screen.findByText("hello");
  expect(callsOf("s3.read").map((p) => p.key)).toEqual(["3.txt"]);
});

it("downloads the selected object to the chosen file", async () => {
  save.mockResolvedValue("/tmp/out.txt");
  show();
  fireEvent.click(await screen.findByText("a.txt"));
  fireEvent.click(await screen.findByText("Download"));
  await waitFor(() => expect(callsOf("s3.download")).toHaveLength(1));
  expect(save).toHaveBeenCalledWith({ defaultPath: "a.txt" });
  expect(callsOf("s3.download")[0]).toMatchObject({ bucket: "b", key: "a.txt", dest: "/tmp/out.txt" });
});

it("drags an object but not a folder out of the window", async () => {
  show();
  fireEvent.dragStart((await screen.findByText("data")).closest("tr")!);
  fireEvent.dragStart(screen.getByText("a.txt").closest("tr")!);
  expect(dragOut.mock.calls.map(([file]) => file)).toEqual([{
    name: "a.txt", method: "s3.download", connectionId: "c", params: expect.objectContaining({ bucket: "b", key: "a.txt" }),
  }]);
});

it("copies the S3 URI and the key", async () => {
  show();
  fireEvent.dblClick(await screen.findByText("data"));
  fireEvent.click(await screen.findByText("inner.txt"));
  fireEvent.click(await screen.findByText("Copy S3 URI"));
  fireEvent.click(screen.getByText("Copy key"));
  expect(copyText.mock.calls).toEqual([["s3://b/data/inner.txt"], ["data/inner.txt"]]);
});

it("changes a typed path to a folder prefix", () => {
  expect(["", "/", "s3://b", "s3://b/x", "/x/y", "x/"].map((p) => normalizePrefix(p, "b")))
    .toEqual(["", "", "", "x/", "x/y/", "x/"]);
});

it("finds the parent of a prefix", () => {
  expect(["a/", "a/b/", "a//"].map(parentPrefix)).toEqual(["", "a/", "a/"]);
});

it("copies a temporary link of an object, but not of a folder", async () => {
  answers["s3.link"] = ({ key }) => ({ url: `https://signed/${String(key)}` });
  render(() => <><S3View conn={conn} tabKey="conn:c" /><Show when={fallbackMenu()}>{(menu) => <PopupMenu {...menu()} onClose={() => setFallbackMenu(null)} />}</Show></>);
  fireEvent.contextMenu(await screen.findByText("data"));
  expect(screen.queryByText("Copy Temporary Link")).toBeNull();
  fireEvent.contextMenu(screen.getByText("a.txt"));
  fireEvent.click(await screen.findByText("Copy Temporary Link"));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://signed/a.txt"));
});

it("finds the names in a partial list that start with the filter text", async () => {
  answers["s3.list"] = ({ startsWith }) => startsWith
    ? page([], [object("zeta.txt")])
    : page([], [object("a.txt")], "next");
  show();
  await screen.findByText("a.txt");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "ze" } });
  fireEvent.click(await screen.findByText('Find names that start with "ze"'));
  await screen.findByText("zeta.txt");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ prefix: "", startsWith: "ze" });
  fireEvent.click(screen.getByText("Show all"));
  await screen.findByText("a.txt");
});
