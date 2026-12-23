import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deleteItems } from "./deleteItems";
import { dialogRequest, resolveDialog } from "./dialogs";
import { clearMessages, endTask, messages, stopTask, tasks } from "./status";
import { queryClient } from "./views/spark/query";

const call = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

let remove: (name: string) => unknown;
const invalidate = vi.spyOn(queryClient, "invalidateQueries");

beforeEach(() => {
  remove = () => null;
  call.mockImplementation(async (method: string, params: { name: string }) =>
    (method === "transfer.cancel" ? { stopped: true } : remove(params.name)));
});
afterEach(() => { tasks().forEach((t) => endTask(t.id)); clearMessages(); vi.clearAllMocks(); });

const deleted = () => call.mock.calls.filter(([method]) => method === "sftp.delete").map(([, params]) => params.name);
const reported = () => messages().map((m) => [m.kind, m.text]);

async function start(count: number, confirmed = true) {
  const done = deleteItems({
    items: Array.from({ length: count }, (_, i) => ({ name: String(i), call: { method: "sftp.delete", params: { name: String(i) }, connectionId: "c" } })),
    note: "from the server.",
    connectionId: "c",
    listMethod: "sftp.list",
  });
  const request = dialogRequest();
  resolveDialog(confirmed || null);
  await done;
  return request;
}

it("shows the number of the items and not more than 5 names, and deletes nothing without a confirmation", async () => {
  expect(await start(7, false)).toMatchObject({
    title: "Delete 7 items?",
    message: "0\n1\n2\n3\n4\nand 2 more\n\nThe app deletes this selection from the server.",
    danger: true,
  });
  expect(call).not.toHaveBeenCalled();
});

it("deletes one item after the other and shows the number of deleted items", async () => {
  const labels: string[] = [];
  let running = 0;
  remove = async () => {
    expect(++running).toBe(1);
    labels.push(tasks()[0].label);
    await Promise.resolve();
    running--;
    return {};
  };
  await start(3);
  expect(labels).toEqual([0, 1, 2].map((n) => `Deleting 3 items… ${n} deleted`));
  expect(reported()).toEqual([["success", "Deleted 3 items"]]);
  expect(tasks()).toEqual([]);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["c", "sftp.list"] });
});

it("continues after a failure and reports the first reason one time", async () => {
  remove = (name) => { if (name !== "1") throw `no ${name}`; return {}; };
  await start(3);
  expect(deleted()).toEqual(["0", "1", "2"]);
  expect(reported()).toEqual([
    ["success", "Deleted 1 item"],
    ["error", "Could not delete 2 of 3 items. The first failure is 0: no 0"],
  ]);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it("stops after 5 failures in a row", async () => {
  remove = () => { throw "no"; };
  await start(7);
  expect(deleted()).toHaveLength(5);
  expect(reported()).toEqual([["error",
    "Could not delete 5 of 7 items. The app stopped after 5 failures in a row and did not try 2 items. The first failure is 0: no"]]);
});

it("stops inside a folder delete and tells what the app deleted", async () => {
  remove = (name) => {
    if (name === "0") return {};
    stopTask(tasks()[0].id);
    throw "-32011: The app deleted 12 items before the stop.";
  };
  await start(3);
  expect(call.mock.calls.map(([method]) => method)).toContain("transfer.cancel");
  expect(deleted()).toEqual(["0", "1"]);
  expect(reported()).toEqual([["info", "Stopped the delete of 3 items. Deleted 1 item. 1: The app deleted 12 items before the stop."]]);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it("starts no other item after a stop during the delete of one item", async () => {
  remove = () => { stopTask(tasks()[0].id); return {}; };
  await start(3);
  expect(deleted()).toEqual(["0"]);
  expect(reported()).toEqual([["info", "Stopped the delete of 3 items. Deleted 1 item"]]);
});
