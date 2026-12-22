// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import FileSystemView from "./FileSystemView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));

const conn = { id: "h", name: "h", type: "hdfs", url: "http://nn:9870" } as Connection;
const file = (name: string) => ({ pathSuffix: name, path: `/${name}`, type: "FILE", length: 5 });
const answers: Record<string, unknown> = {
  "hdfs.list": [file("a.json"), file("b.parquet"), file("c.log")],
  "hdfs.read": { bytes: 5, binary: false, text: "hello" },
  "hdfs.preview": { schema: [{ name: "id" }], rows: [["row-1"]] },
};
const pathsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params.path);

afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); });

it("opens a JSON file as text and reads its rows only after the switch", async () => {
  call.mockImplementation(async (method: string) => answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("a.json"));
  await screen.findByText("hello");
  expect(pathsOf("hdfs.preview")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Table" }));
  await screen.findByText("row-1");
  expect(pathsOf("hdfs.preview")).toEqual(["/a.json"]);
  expect(pathsOf("hdfs.read")).toEqual(["/a.json"]);
});

it("shows the switch only for a file that can be text and a table", async () => {
  call.mockImplementation(async (method: string) => answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("b.parquet"));
  await screen.findByText("row-1");
  expect(screen.queryByRole("button", { name: "Text" })).toBeNull();
  fireEvent.click(screen.getByText("c.log"));
  await screen.findByText("hello");
  expect(screen.queryByRole("button", { name: "Table" })).toBeNull();
});

it("tells that a table preview is partial, and reads more rows on request", async () => {
  const total = 700;
  const larger = Promise.withResolvers<void>();
  call.mockImplementation(async (method: string, params: { limit: number }) => {
    if (method !== "hdfs.preview") return answers[method];
    if (params.limit > 200) await larger.promise;
    return { schema: [{ name: "id" }], rows: Array.from({ length: Math.min(total, params.limit) }, (_, i) => [`row-${i}`]) };
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("b.parquet"));
  await screen.findByText("The first 200 rows are shown.");
  fireEvent.click(screen.getByText("Show more"));
  expect(screen.getByText("row-0")).toBeTruthy();
  larger.resolve();
  await waitFor(() => expect(screen.queryByText(/rows are shown/)).toBeNull());
  expect(call.mock.calls.filter(([m]) => m === "hdfs.preview").map(([, p]) => p.limit)).toEqual([200, 1000]);
});
