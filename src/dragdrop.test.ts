// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "./connections/types";
import { uploadDroppedFiles, type DropTarget } from "./dragdrop";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, messages, stopTask, tasks } from "./status";
import { setState } from "./store";
import { queryClient } from "./views/spark/query";

const call = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("./dialogs", () => ({ confirmDialog }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const STOPPED = "-32011: The transfer was stopped.";
const target: DropTarget = { kind: "hdfs", connId: "h", path: "/x" };
const FILES = ["/tmp/a", "/tmp/b", "/tmp/c"];

type Params = Record<string, unknown>;
let upload: (params: Params) => unknown;
const refresh = vi.spyOn(queryClient, "invalidateQueries");

beforeEach(() => {
  setState("connections", [
    { id: "h", name: "h", type: "hdfs", url: "http://h", authType: "none" },
    { id: "z", name: "z", type: "zeppelin", url: "http://z", authType: "none" },
  ] as Connection[]);
  call.mockImplementation(async (method: string, params: Params) =>
    (method === "transfer.cancel" ? { stopped: true } : upload(params)));
});
afterEach(() => { clearMessages(); vi.clearAllMocks(); });

const uploads = () => call.mock.calls.filter(([m]) => m === "hdfs.upload").map(([, params]) => params as Params);
const stop = () => stopTask(tasks()[0].id);
const reported = () => messages().map((m) => [m.kind, m.text]);

it("counts the finished files and the part of the present file in one task", async () => {
  const seen: unknown[] = [];
  upload = ({ transferId }) => {
    seen.push(tasks()[0].progress);
    dispatchSidecarNotification({ method: "transfer.progress", params: { id: transferId, done: 512, total: 1024 } });
    seen.push(tasks()[0].progress, tasks()[0].label);
  };
  await uploadDroppedFiles(["/tmp/a", "/tmp/b"], target);
  expect(seen).toEqual([
    0, 0.25, "Uploading 2 files to /x… File 1: 512 B of 1.0 KiB",
    0.5, 0.75, "Uploading 2 files to /x… File 2: 512 B of 1.0 KiB",
  ]);
  expect(tasks()).toEqual([]);
  expect(reported()).toEqual([["success", "Uploaded 2 files to /x"]]);
});

it("stops the present file, starts no other file, and counts the files that it sent", async () => {
  upload = ({ source }) => {
    if (source !== "/tmp/b") return {};
    stop();
    throw `${STOPPED} The partial file was removed.`;
  };
  await uploadDroppedFiles(FILES, target);
  expect(uploads().map((p) => p.source)).toEqual(["/tmp/a", "/tmp/b"]);
  expect(reported()).toEqual([
    ["success", "Uploaded 1 file to /x"],
    ["info", 'Stopped the upload of "b". The partial file was removed.'],
  ]);
});

it("loads the folder again after a stopped upload, because the upload can change the folder", async () => {
  upload = () => { throw STOPPED; };
  await uploadDroppedFiles(["/tmp/a"], target);
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["h", "hdfs.list"] });
});

it("starts no upload after a stop while the question about the replacement is open", async () => {
  upload = () => { throw "-32000: a already exists"; };
  confirmDialog.mockImplementation(async () => { stop(); return true; });
  await uploadDroppedFiles(FILES, target);
  expect(uploads().map((p) => [p.source, p.overwrite])).toEqual([["/tmp/a", false]]);
  expect(reported()).toEqual([["info", 'Stopped the upload of "a"']]);
});

it("imports notes without a stop and without a transfer id", async () => {
  upload = (params) => {
    expect(params).not.toHaveProperty("transferId");
    expect(tasks()[0].stop).toBeUndefined();
  };
  await uploadDroppedFiles(["/tmp/n.zpln"], { kind: "zeppelin", connId: "z", path: "f" });
  expect(reported()).toEqual([["success", "Imported 1 note into /f"]]);
});
