// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "./connections/types";
import { downloadFileSystemFolder, downloadObjectFolder } from "./folderDownload";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, endTask, messages, stopTask, tasks } from "./status";

const call = vi.hoisted(() => vi.fn());
const open = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }));

const STOPPED = "-32011: The transfer was stopped.";
const s3 = { id: "c", name: "c", type: "s3", authType: "none", s3: { bucket: "b", region: "r" } } as Connection;
const sftp = { id: "f", name: "f", type: "sftp", authType: "none", sftp: { sshHost: "box" } } as Connection;

type Params = Record<string, unknown>;
let answers: Record<string, (params: Params) => unknown>;

const folder = (path: string) => ({ name: path.split("/").at(-2), path });
const object = (key: string) => ({ name: key.slice(key.lastIndexOf("/") + 1), key, size: 5 });
const page = (folders: string[], keys: string[], nextToken: string | null = null) =>
  ({ folders: folders.map(folder), objects: keys.map(object), nextToken });
const entry = (path: string, type: string, link = false) =>
  ({ pathSuffix: path.slice(path.lastIndexOf("/") + 1), path, type, link, length: 5 });

beforeEach(() => {
  open.mockResolvedValue("/local");
  answers = {
    "s3.list": () => page([], ["out/a", "out/b", "out/c"]),
    "s3.download": () => ({ bytes: 1024 }),
    "sftp.download": () => ({ bytes: 5 }),
    "transfer.createFolder": () => ({}),
    "transfer.cancel": () => ({ stopped: true }),
  };
  call.mockImplementation(async (method: string, params: Params) => answers[method](params));
});
afterEach(() => { tasks().forEach((t) => endTask(t.id)); clearMessages(); vi.clearAllMocks(); });

const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Params);
const reported = () => messages().map((m) => [m.kind, m.text]);
const stop = () => stopTask(tasks()[0].id);
const downloadOut = () => downloadObjectFolder("s3", s3, { name: "out", path: "out/" });
const downloaded = () => callsOf("s3.download").map((p) => p.key);

it("saves the files of all pages and subfolders of an object store, but no folder markers", async () => {
  answers["s3.list"] = ({ prefix, continuationToken }) => {
    if (prefix === "out/x/") return page([], ["out/x/", "out/x/c"]);
    // Azure can list one folder on two pages.
    return continuationToken === "next" ? page(["out/x/"], ["out/b"]) : page(["out/x/"], ["out/a"], "next");
  };
  await downloadOut();
  expect(open).toHaveBeenCalledWith({ directory: true });
  expect(callsOf("s3.list").map((p) => [p.prefix, p.continuationToken]))
    .toEqual([["out/", undefined], ["out/", "next"], ["out/x/", undefined]]);
  expect(callsOf("transfer.createFolder")).toEqual([{ folder: "/local/out" }]);
  expect(callsOf("s3.download").map((p) => [p.bucket, p.key, p.folder, p.relativePath])).toEqual([
    ["b", "out/a", "/local/out", ["a"]],
    ["b", "out/b", "/local/out", ["b"]],
    ["b", "out/x/c", "/local/out", ["x", "c"]],
  ]);
  expect(reported()).toEqual([["success", "Saved 3 files (3.0 KiB) to /local/out"]]);
  expect(tasks()).toEqual([]);
});

it("follows links to files but not links to folders", async () => {
  answers["sftp.list"] = ({ path }) => path === "/d/sub" ? [entry("/d/sub/a", "FILE")] : [
    entry("/d/sub", "DIRECTORY"), entry("/d/loop", "DIRECTORY", true), entry("/d/link", "FILE", true), entry("/d/socket", "OTHER"),
  ];
  await downloadFileSystemFolder("sftp", sftp, { name: "d", path: "/d" });
  expect(callsOf("sftp.list").map((p) => [p.sshHost, p.path])).toEqual([["box", "/d"], ["box", "/d/sub"]]);
  expect(callsOf("sftp.download").map((p) => [p.path, p.relativePath])).toEqual([["/d/link", ["link"]], ["/d/sub/a", ["sub", "a"]]]);
  expect(reported()).toEqual([["success", "Saved 2 files (10 B) to /local/d. The app did not save 2 links or special items."]]);
});

it("shows the number of found files, and then the part of the present file", async () => {
  const seen: unknown[] = [];
  const see = () => seen.push([tasks()[0].label, tasks()[0].progress]);
  answers["s3.list"] = ({ continuationToken }) => {
    see();
    return continuationToken ? page([], ["out/b"]) : page([], ["out/a"], "next");
  };
  answers["s3.download"] = ({ transferId }) => {
    dispatchSidecarNotification({ method: "transfer.progress", params: { id: transferId, done: 512, total: 1024 } });
    see();
    return { bytes: 1024 };
  };
  await downloadOut();
  expect(seen).toEqual([
    ['Downloading "out"…', undefined],
    ['Downloading "out"… 1 file found', undefined],
    ['Downloading 2 files from "out"… File 1: 512 B of 1.0 KiB', 0.25],
    ['Downloading 2 files from "out"… File 2: 512 B of 1.0 KiB', 0.75],
  ]);
});

it("does nothing when the user selects no target", async () => {
  open.mockResolvedValue(null);
  await downloadOut();
  expect(call).not.toHaveBeenCalled();
  expect(reported()).toEqual([]);
});

it("creates nothing for a folder without files", async () => {
  answers["s3.list"] = ({ prefix }) => (prefix === "out/" ? page(["out/x/"], []) : page([], []));
  await downloadOut();
  expect(callsOf("transfer.createFolder")).toEqual([]);
  expect(reported()).toEqual([["info", 'The folder "out" has no files, so the app saved nothing.']]);
});

it("names the items that it left out when no file is saved", async () => {
  answers["sftp.list"] = () => [entry("/d/loop", "DIRECTORY", true)];
  await downloadFileSystemFolder("sftp", sftp, { name: "d", path: "/d" });
  answers["sftp.list"] = () => [entry("/d/a", "FILE"), entry("/d/socket", "OTHER")];
  answers["sftp.download"] = () => { throw "no"; };
  await downloadFileSystemFolder("sftp", sftp, { name: "d", path: "/d" });
  answers["sftp.download"] = () => { stop(); throw STOPPED; };
  await downloadFileSystemFolder("sftp", sftp, { name: "d", path: "/d" });
  const note = "The app did not save 1 link or special item.";
  expect(reported()).toEqual([
    ["info", `The folder "d" has no files, so the app saved nothing. ${note}`],
    ["error", `Could not download 1 of 1 file from "d". ${note} The first failure is a: no`],
    ["info", `Stopped the download of "d". Saved 0 files (0 B) to /local/d. ${note}`],
  ]);
});

it("downloads nothing when the local folder exists or when a list fails", async () => {
  answers["transfer.createFolder"] = () => { throw "-32000: /local/out already exists."; };
  await downloadOut();
  answers["s3.list"] = () => { throw "-32000: AccessDenied"; };
  await downloadOut();
  expect(downloaded()).toEqual([]);
  expect(reported()).toEqual([["error", "-32000: /local/out already exists."], ["error", "-32000: AccessDenied"]]);
});

it("stops during the walk before the next list request", async () => {
  answers["s3.list"] = () => { stop(); return page([], ["out/a"], "next"); };
  await downloadOut();
  expect(callsOf("s3.list")).toHaveLength(1);
  expect(callsOf("transfer.createFolder")).toEqual([]);
  expect(reported()).toEqual([["info", 'Stopped the download of "out"']]);
  expect(tasks()).toEqual([]);
});

it("stops the present file, starts no other file, and keeps the complete files", async () => {
  answers["s3.download"] = ({ key }) => {
    if (key === "out/a") return { bytes: 5 };
    stop();
    throw STOPPED;
  };
  await downloadOut();
  expect(downloaded()).toEqual(["out/a", "out/b"]);
  expect(callsOf("transfer.cancel")).toHaveLength(1);
  expect(reported()).toEqual([["info", 'Stopped the download of "out". Saved 1 file (5 B) to /local/out']]);
});

it("continues after a failed file and reports the first reason one time", async () => {
  answers["s3.download"] = ({ key }) => {
    if (key === "out/b") return { bytes: 5 };
    throw `-32000: no ${String(key)}`;
  };
  await downloadOut();
  expect(reported()).toEqual([
    ["success", "Saved 1 file (5 B) to /local/out"],
    ["error", 'Could not download 2 of 3 files from "out". The first failure is a: -32000: no out/a'],
  ]);
});

it("ends after 5 failures in a row, and a complete file starts the count again", async () => {
  const names = Array.from({ length: 12 }, (_, i) => `out/${i}`);
  answers["s3.list"] = () => page([], names);
  answers["s3.download"] = ({ key }) => {
    if (key === "out/4") return { bytes: 5 };
    throw "sidecar process exited";
  };
  await downloadOut();
  expect(downloaded()).toEqual(names.slice(0, 10));
  expect(reported()).toEqual([
    ["success", "Saved 1 file (5 B) to /local/out"],
    ["error", 'Could not download 9 of 12 files from "out". The app stopped after 5 failures in a row and did not try 2 files. '
      + "The first failure is 0: sidecar process exited"],
  ]);
});
