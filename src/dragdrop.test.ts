// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "./connections/types";
import { installFileDrop, uploadDroppedFiles, type DropTarget } from "./dragdrop";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, messages, stopTask, tasks } from "./status";
import { setState } from "./store";
import { queryClient } from "./views/spark/query";

const call = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("./dialogs", () => ({ confirmDialog }));
const webview = vi.hoisted(() => ({ onDragDropEvent: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => webview }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const STOPPED = "-32011: The transfer was stopped.";
const target: DropTarget = { kind: "hdfs", connId: "h", path: "/x" };
const FILES = ["/tmp/a", "/tmp/b", "/tmp/c"];

type Params = Record<string, unknown>;
let upload: (params: Params) => unknown;
let answers: Record<string, (params: Params) => unknown>;
let folders: Record<string, unknown>;
const refresh = vi.spyOn(queryClient, "invalidateQueries");

beforeEach(() => {
  setState("connections", [
    { id: "h", name: "h", type: "hdfs", url: "http://h", authType: "none" },
    { id: "b", name: "b", type: "s3", s3: { bucket: "b", region: "r" }, authType: "none" },
    { id: "z", name: "z", type: "zeppelin", url: "http://z", authType: "none" },
  ] as Connection[]);
  answers = {
    "transfer.cancel": () => ({ stopped: true }),
    "transfer.localFiles": ({ source }) => folders[String(source)] ?? { folder: false },
  };
  folders = {};
  call.mockImplementation(async (method: string, params: Params) => (answers[method] ?? upload)(params));
});
afterEach(() => { clearMessages(); vi.clearAllMocks(); confirmDialog.mockReset(); });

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

const localFolder = (path: string, files: string[], subfolders: string[] = [], skipped = 0) => ({
  folder: true,
  folders: subfolders.map((name) => name.split("/")),
  files: files.map((name) => ({ path: `${path}/${name}`, relativePath: name.split("/"), size: 512 })),
  skipped,
});
const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Params);
const s3Target: DropTarget = { kind: "s3", connId: "b", path: "data/" };

it("sends the plain files first, and then a folder with its subfolders after a confirmation", async () => {
  folders["/tmp/out"] = localFolder("/tmp/out", ["a", "x/b"], ["x", "x/empty"], 2);
  answers["hdfs.mkdir"] = () => ({});
  upload = () => ({ bytes: 512 });
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/out", "/tmp/plain"], target);
  expect(confirmDialog.mock.calls).toEqual([[{
    title: 'Upload the folder "out"?', message: "The app uploads 2 files (1.0 KiB) to /x/out.", confirmLabel: "Upload",
  }]]);
  expect(calls("hdfs.mkdir").map((p) => [p.baseUrl, p.path])).toEqual(
    ["/x/out", "/x/out/x", "/x/out/x/empty"].map((path) => ["http://h", path]));
  expect(uploads().map((p) => [p.source, p.path, p.overwrite])).toEqual([
    ["/tmp/plain", "/x/plain", false], ["/tmp/out/a", "/x/out/a", false], ["/tmp/out/x/b", "/x/out/x/b", false],
  ]);
  expect(reported()).toEqual([
    ["success", "Uploaded 1 file to /x"],
    ["success", "Uploaded 2 files to /x/out. The app did not upload 2 links or special items."],
  ]);
  expect(refresh).toHaveBeenLastCalledWith({ queryKey: ["h", "hdfs.list"] });
  expect(tasks()).toEqual([]);
});

it("creates an empty folder on a file system, but not in an object store", async () => {
  folders["/tmp/out"] = localFolder("/tmp/out", [], ["x"]);
  answers["hdfs.mkdir"] = () => ({});
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/out"], target);
  await uploadDroppedFiles(["/tmp/out"], s3Target);
  expect(calls("hdfs.mkdir")).toHaveLength(2);
  expect(calls("s3.list")).toEqual([]);
  expect(reported()).toEqual([
    ["success", "Uploaded 0 files to /x/out"],
    ["info", 'The folder "out" has no files, so the app uploaded nothing.'],
  ]);
});

it("uploads the files of a folder to S3 keys only when no key of the folder exists", async () => {
  folders["/tmp/out"] = localFolder("/tmp/out", ["a", "x/b"], ["x"]);
  confirmDialog.mockResolvedValue(true);
  // The marker of an empty folder is also an existing folder.
  answers["s3.list"] = () => ({ folders: [], objects: [{ name: "out/", key: "data/out/" }], nextToken: null });
  answers["s3.upload"] = () => ({ bytes: 512 });
  await uploadDroppedFiles(["/tmp/out"], s3Target);
  expect(calls("s3.upload")).toEqual([]);
  answers["s3.list"] = () => ({ folders: [], objects: [], nextToken: null });
  await uploadDroppedFiles(["/tmp/out"], s3Target);
  expect(calls("s3.list")[0]).toMatchObject({ bucket: "b", prefix: "data/", startsWith: "out/" });
  expect(calls("s3.upload").map((p) => [p.bucket, p.key, p.source, p.overwrite])).toEqual([
    ["b", "data/out/a", "/tmp/out/a", false], ["b", "data/out/x/b", "/tmp/out/x/b", false],
  ]);
  expect(reported()).toEqual([
    ["error", "s3://b/data/out already exists."], ["success", "Uploaded 2 files to s3://b/data/out"],
  ]);
});

it("sends nothing of a folder that the user refuses, that exists or that the app cannot read, and continues", async () => {
  for (const name of ["no", "old", "new"]) folders[`/tmp/${name}`] = localFolder(`/tmp/${name}`, ["a"]);
  const { "transfer.localFiles": localFiles } = answers;
  answers["transfer.localFiles"] = (params) => { if (params.source === "/tmp/secret") throw "denied"; return localFiles(params); };
  answers["hdfs.mkdir"] = ({ path }) => { if (path === "/x/old") throw "-32000: /x/old already exists."; return {}; };
  upload = () => ({ bytes: 512 });
  confirmDialog.mockResolvedValueOnce(false).mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/secret", "/tmp/no", "/tmp/old", "/tmp/new"], target);
  expect(uploads().map((p) => p.path)).toEqual(["/x/new/a"]);
  expect(reported()).toEqual([
    ["error", "denied"], ["error", "-32000: /x/old already exists."], ["success", "Uploaded 1 file to /x/new"],
  ]);
});

it("ends all folders after a stop and gives the number of the complete files", async () => {
  for (const name of ["one", "two"]) folders[`/tmp/${name}`] = localFolder(`/tmp/${name}`, ["a", "b", "c"]);
  answers["hdfs.mkdir"] = () => ({});
  upload = ({ source }) => {
    if (source !== "/tmp/one/b") return { bytes: 512 };
    stop();
    throw STOPPED;
  };
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/one", "/tmp/two"], target);
  expect(uploads().map((p) => p.source)).toEqual(["/tmp/one/a", "/tmp/one/b"]);
  expect(confirmDialog).toHaveBeenCalledTimes(1);
  expect(reported()).toEqual([["info", 'Stopped the upload of "one". Uploaded 1 file to /x/one']]);
  expect(refresh).toHaveBeenLastCalledWith({ queryKey: ["h", "hdfs.list"] });
});

it("starts no folder after a stop of the plain files or of the new subfolders", async () => {
  folders["/tmp/out"] = localFolder("/tmp/out", ["a"], ["x"]);
  upload = () => { stop(); throw STOPPED; };
  await uploadDroppedFiles(["/tmp/plain", "/tmp/out"], target);
  expect(confirmDialog).not.toHaveBeenCalled();
  answers["hdfs.mkdir"] = () => { stop(); return {}; };
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/out"], target);
  expect(calls("hdfs.mkdir")).toHaveLength(1);
  expect(uploads().map((p) => p.source)).toEqual(["/tmp/plain"]);
});

it("does not ask about a file of a new folder that exists", async () => {
  folders["/tmp/out"] = localFolder("/tmp/out", ["a"]);
  answers["hdfs.mkdir"] = () => ({});
  upload = ({ path }) => { throw `-32000: ${String(path)} already exists.`; };
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles(["/tmp/out"], target);
  expect(confirmDialog).toHaveBeenCalledTimes(1);
  expect(reported()).toEqual([
    ["error", 'Could not upload 1 of 1 file from "out". The first failure is a: -32000: /x/out/a already exists.'],
  ]);
});

it("tells that the list hides the uploaded files with a dot at the start of the name", async () => {
  upload = () => ({});
  folders["/tmp/.git"] = localFolder("/tmp/.git", ["config"]);
  answers["hdfs.mkdir"] = () => ({});
  confirmDialog.mockResolvedValue(true);
  const hiding: DropTarget = { ...target, hidesDotFiles: true };
  await uploadDroppedFiles(["/tmp/.env"], hiding);
  await uploadDroppedFiles(["/tmp/.env", "/tmp/a"], hiding);
  await uploadDroppedFiles(["/tmp/.git"], hiding);
  await uploadDroppedFiles(["/tmp/a"], hiding);
  await uploadDroppedFiles(["/tmp/.env", "/tmp/a"], target);
  const note = "The list hides the names that start with a dot.";
  expect(reported()).toEqual([
    ["success", `Uploaded 1 file to /x. ${note}`],
    ["success", `Uploaded 2 files to /x. ${note}`],
    ["success", `Uploaded 1 file to /x/.git. ${note}`],
    ["success", "Uploaded 1 file to /x"],
    ["success", "Uploaded 2 files to /x"],
  ]);
});

const isStale = (key: unknown[]) => queryClient.getQueryState(key)?.isInvalidated;

it.each([[target, "h", "hdfs", "path", "/x/"], [s3Target, "b", "s3", "key", "data/"]])(
  "loads only the previews of the sent files again, also after an error and a stop", async (place, id, service, field, folder) => {
    const keyOf = (method: string, name: string) => [id, `${service}.${method}`, { [field]: `${folder}${name}`, limit: 200 }];
    for (const name of ["a", "b", "c", "other"]) for (const method of ["preview", "read"]) queryClient.setQueryData(keyOf(method, name), {});
    upload = ({ source }) => {
      if (source === "/tmp/b") throw "denied";
      if (source === "/tmp/c") { stop(); throw STOPPED; }
      return {};
    };
    await uploadDroppedFiles(FILES, place);
    for (const method of ["preview", "read"]) {
      expect(["a", "b", "c", "other"].map((name) => isStale(keyOf(method, name)))).toEqual([true, false, false, false]);
    }
    queryClient.clear();
  });

it("sends composed names to the server and keeps the local paths", async () => {
  const [folder, file] = ["e\u0301te\u0301", "cafe\u0301"];
  const [remoteFolder, remoteFile] = ["\u00e9t\u00e9", "caf\u00e9"];
  const local = `/tmp/${folder}`;
  folders[local] = localFolder(local, [`${folder}/${file}`], [folder]);
  answers["hdfs.mkdir"] = () => ({});
  answers["s3.list"] = () => ({ folders: [], objects: [], nextToken: null });
  upload = () => ({ bytes: 512 });
  confirmDialog.mockResolvedValue(true);
  for (const place of [target, s3Target]) await uploadDroppedFiles([`/tmp/${file}`, local], place);
  const sources = [`/tmp/${file}`, `${local}/${folder}/${file}`];
  expect(uploads().map((p) => p.path)).toEqual([`/x/${remoteFile}`, `/x/${remoteFolder}/${remoteFolder}/${remoteFile}`]);
  expect(uploads().map((p) => p.source)).toEqual(sources);
  expect(calls("hdfs.mkdir").map((p) => p.path)).toEqual([`/x/${remoteFolder}`, `/x/${remoteFolder}/${remoteFolder}`]);
  expect(calls("s3.list").at(-1)?.startsWith).toBe(`${remoteFolder}/`);
  expect(calls("s3.upload").map((p) => p.key)).toEqual([`data/${remoteFile}`, `data/${remoteFolder}/${remoteFolder}/${remoteFile}`]);
  expect(calls("s3.upload").map((p) => p.source)).toEqual(sources);
});

const [DECOMPOSED, COMPOSED] = ["cafe\u0301", "caf\u00e9"];
const refuseExisting = (existing: string) => ({ path, key, overwrite }: Params) => {
  if ((path ?? key) === existing && !overwrite) throw `-32000: ${existing} already exists.`;
  return { bytes: 512 };
};
const storedObject = (name: string) => ({ name, key: `data/${name}` });

it("asks to replace a file whose decomposed name is on the file system, and lists the folder once", async () => {
  answers["hdfs.list"] = () => [{ pathSuffix: "plain" }, { pathSuffix: DECOMPOSED }];
  upload = refuseExisting(`/x/${DECOMPOSED}`);
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles([`/tmp/${COMPOSED}`, "/tmp/\u00e9t\u00e9", "/tmp/plain"], target);
  expect(confirmDialog).toHaveBeenCalledTimes(1);
  expect(uploads().map((p) => [p.path, p.overwrite])).toEqual([
    [`/x/${DECOMPOSED}`, false], [`/x/${DECOMPOSED}`, true], ["/x/\u00e9t\u00e9", false], ["/x/plain", false],
  ]);
  expect(calls("hdfs.list")).toEqual([expect.objectContaining({ baseUrl: "http://h", path: "/x" })]);
});

it("asks to replace an object whose decomposed name is in the store, also after an empty page", async () => {
  answers["s3.list"] = ({ continuationToken }) => (continuationToken
    ? { folders: [], objects: [storedObject(DECOMPOSED), storedObject(`${DECOMPOSED}.txt`)], nextToken: "t2" }
    : { folders: [], objects: [], nextToken: "t1" });
  answers["s3.upload"] = refuseExisting(`data/${DECOMPOSED}`);
  confirmDialog.mockResolvedValue(true);
  await uploadDroppedFiles([`/tmp/${COMPOSED}`], s3Target);
  expect(calls("s3.upload").map((p) => [p.key, p.overwrite])).toEqual([[`data/${DECOMPOSED}`, false], [`data/${DECOMPOSED}`, true]]);
  expect(calls("s3.list").map((p) => [p.prefix, p.startsWith, p.continuationToken])).toEqual([
    ["data/", DECOMPOSED, undefined], ["data/", DECOMPOSED, "t1"],
  ]);
});

it("finds an existing folder with a decomposed name", async () => {
  folders[`/tmp/${COMPOSED}`] = localFolder(`/tmp/${COMPOSED}`, ["a"]);
  answers["hdfs.list"] = () => [{ pathSuffix: DECOMPOSED }];
  answers["hdfs.mkdir"] = ({ path }) => { if (path === `/x/${DECOMPOSED}`) throw `-32000: ${path} already exists.`; return {}; };
  answers["s3.list"] = ({ startsWith }) =>
    ({ folders: [], objects: startsWith === `${DECOMPOSED}/` ? [storedObject(`${DECOMPOSED}/a`)] : [], nextToken: null });
  upload = () => ({ bytes: 512 });
  confirmDialog.mockResolvedValue(true);
  for (const place of [target, s3Target]) await uploadDroppedFiles([`/tmp/${COMPOSED}`], place);
  expect(reported()).toEqual([
    ["error", `-32000: /x/${DECOMPOSED} already exists.`], ["error", `s3://b/data/${DECOMPOSED} already exists.`],
  ]);
  expect([...uploads(), ...calls("s3.upload")]).toEqual([]);
});

it("uploads with the composed name when the list of the target folder fails", async () => {
  for (const method of ["hdfs.list", "s3.list"]) answers[method] = () => { throw "denied"; };
  upload = () => ({});
  for (const place of [target, s3Target]) await uploadDroppedFiles([`/tmp/${DECOMPOSED}`], place);
  expect(uploads().map((p) => p.path)).toEqual([`/x/${COMPOSED}`]);
  expect(calls("s3.upload").map((p) => p.key)).toEqual([`data/${COMPOSED}`]);
});

describe("a file drag from the system", () => {
  let send: (payload: unknown) => void;
  let under: Element | null;
  const position = { x: 200, y: 100 };
  const marked = () => [...document.querySelectorAll(".drop-target")].map((el) => el.id);
  const byId = (id: string) => document.getElementById(id);

  beforeEach(async () => {
    document.body.innerHTML = `
      <div class="tree">
        <div id="folder" data-drop-kind="zeppelin" data-drop-conn="z" data-drop-path="etl"></div>
        <div id="other" data-drop-kind="zeppelin" data-drop-conn="z" data-drop-path="ml"></div>
        <div id="note" data-drop-kind="zeppelin" data-drop-conn="z" data-drop-path="etl" data-drop-file="true"><span id="name"></span></div>
      </div>
      <div id="list" data-drop-kind="hdfs" data-drop-conn="h" data-drop-path="/x" data-drop-hides-dot-files="true"></div>
      <div id="outside"></div>`;
    under = null;
    document.elementFromPoint = vi.fn(() => under);
    upload = () => ({});
    await installFileDrop();
    const listener = webview.onDragDropEvent.mock.lastCall![0];
    send = (payload) => listener({ payload });
  });
  afterEach(() => { send({ type: "leave" }); document.body.innerHTML = ""; });

  it("marks the zone under the pointer, and the folder of a note, until the drag leaves", () => {
    under = byId("list");
    send({ type: "enter", paths: ["/tmp/a"], position });
    expect(marked()).toEqual(["list"]);
    under = byId("name");
    send({ type: "over", position });
    expect(marked()).toEqual(["folder"]);
    under = byId("outside");
    send({ type: "over", position });
    expect(marked()).toEqual([]);
    under = byId("other");
    send({ type: "over", position });
    send({ type: "leave" });
    expect(marked()).toEqual([]);
  });

  it("finds the zone in the scale of the interface", () => {
    setState("settings", "uiScale", 125);
    send({ type: "enter", paths: ["/tmp/a"], position });
    setState("settings", "uiScale", 100);
    expect(document.elementFromPoint).toHaveBeenCalledWith(160, 80);
  });

  it("does not mark a zone and does not upload for a drag that has no files", () => {
    under = byId("list");
    send({ type: "enter", paths: [], position });
    send({ type: "over", position });
    expect(marked()).toEqual([]);
    send({ type: "drop", paths: [], position });
    expect(call).not.toHaveBeenCalled();
    expect(reported()).toEqual([]);
  });

  it("uploads the dropped files to the zone, and tells that its list hides a dot file", async () => {
    under = byId("list");
    send({ type: "enter", paths: ["/tmp/.env"], position });
    send({ type: "drop", paths: ["/tmp/.env"], position });
    expect(marked()).toEqual([]);
    await vi.waitFor(() => expect(uploads().map((p) => p.path)).toEqual(["/x/.env"]));
    await vi.waitFor(() => expect(reported()).toEqual([["success", expect.stringContaining("hides the names that start with a dot")]]));
  });

  it("tells where the user can drop when no zone is under the pointer", () => {
    under = byId("outside");
    send({ type: "drop", paths: ["/tmp/a"], position });
    expect(call).not.toHaveBeenCalled();
    expect(reported()).toEqual([["info", expect.stringMatching(/^Drop the files on a Zeppelin folder/)]]);
  });
});
