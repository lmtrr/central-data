import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportOutcome, transferFiles, type Outcome } from "./folderTransfer";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, endTask, messages, startTask, stopTask, tasks } from "./status";
import { createTransferRunner } from "./transfer";

const call = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const STOPPED = "-32011: The transfer was stopped.";
const LABEL = "Downloading…";

interface Running { id: string; answer: PromiseWithResolvers<{ bytes: number }> }
let started: string[];
let running: Record<string, Running>;
let cancelled: string[];

beforeEach(() => {
  started = [];
  running = {};
  cancelled = [];
  call.mockImplementation((method: string, params: { id: string; name: string; transferId: string }) => {
    if (method === "transfer.cancel") {
      cancelled.push(...started.filter((name) => running[name].id === params.id));
      return Promise.resolve({ stopped: true });
    }
    const answer = Promise.withResolvers<{ bytes: number }>();
    started.push(params.name);
    running[params.name] = { id: params.transferId, answer };
    return answer.promise;
  });
});
afterEach(() => { tasks().forEach((t) => endTask(t.id)); clearMessages(); vi.clearAllMocks(); });

const settled = () => new Promise((resolve) => setTimeout(resolve));

async function complete(...names: string[]) {
  names.forEach((name) => running[name].answer.resolve({ bytes: 5 }));
  await settled();
}

async function fail(name: string, reason = `no ${name}`) {
  running[name].answer.reject(reason);
  await settled();
}

async function start(count: number) {
  const runner = createTransferRunner();
  const task = startTask(LABEL, undefined, runner.stop);
  const files = Array.from({ length: count }, (_, i) => ({ relativePath: [String(i)] }));
  let outcome: Outcome | undefined;
  const done = transferFiles({
    files, label: LABEL, runner, task,
    callOf: ({ relativePath: [name] }) => ({ method: "s3.download", params: { name }, connectionId: "c" }),
  }).then((result) => { outcome = result; });
  await settled();
  return { done, stop: () => stopTask(task), outcome: () => outcome };
}

const report = (count: number, outcome: Outcome) => {
  reportOutcome({ action: "download", subject: '"out"', count, done: `Saved ${outcome.complete}`, note: "" }, outcome);
  return messages().map((m) => [m.kind, m.text]);
};
const progress = (name: string, done: number, total: number | null) =>
  dispatchSidecarNotification({ method: "transfer.progress", params: { id: running[name].id, done, total } });

it("sends 4 files at the same time, and starts the next file when one ends", async () => {
  const { done, outcome } = await start(6);
  expect(started).toEqual(["0", "1", "2", "3"]);
  await complete("2");
  expect(started).toEqual(["0", "1", "2", "3", "4"]);
  await fail("0");
  expect(started).toEqual(["0", "1", "2", "3", "4", "5"]);
  await complete("1", "3", "4", "5");
  await done;
  expect(outcome()).toEqual({ complete: 5, bytes: 25, failed: 1, firstFailure: "0: no 0", stopped: false });
});

it("stops all running files, starts no other, and waits until all of them end", async () => {
  const { done, stop, outcome } = await start(9);
  await complete("0");
  stop();
  await settled();
  expect(cancelled).toEqual(["1", "2", "3", "4"]);
  await fail("1", STOPPED);
  await complete("2");
  await fail("3", "disk full");
  expect(outcome()).toBeUndefined();
  await fail("4", STOPPED);
  await done;
  expect(started).toHaveLength(5);
  expect(outcome()).toEqual({ complete: 2, bytes: 10, failed: 1, firstFailure: "3: disk full", stopped: true });
  expect(report(9, outcome()!)).toEqual([
    ["info", 'Stopped the download of "out". Saved 2'],
    ["error", 'Could not download 1 of 9 files from "out". The first failure is 3: disk full'],
  ]);
});

it("counts the failures in a row in the order of their end, and a late success starts no other file", async () => {
  const { done, outcome } = await start(12);
  await fail("3");
  await fail("1");
  await complete("0");
  for (const name of ["2", "4", "5", "6"]) await fail(name);
  expect(started).toHaveLength(11);
  await fail("7");
  expect(outcome()).toBeUndefined();
  await complete("8", "9");
  await fail("10");
  await done;
  expect(started).toHaveLength(11);
  expect(report(12, outcome()!)).toEqual([
    ["success", "Saved 3"],
    ["error", 'Could not download 8 of 12 files from "out". The app stopped after 5 failures in a row and did not try 1 file. '
      + "The first failure is 3: no 3"],
  ]);
});

it("adds the parts of the running files to the progress, which never goes back", async () => {
  const { done, stop } = await start(5);
  const shown = () => [tasks()[0].label, tasks()[0].progress];
  expect(shown()).toEqual([`${LABEL} 0 complete`, 0]);
  progress("0", 2, 4);
  progress("1", 1, 4);
  expect(shown()).toEqual([`${LABEL} 0 complete`, 0.75 / 5]);
  progress("1", 2, null);
  progress("0", 6, 4);
  expect(shown()).toEqual([`${LABEL} 0 complete`, 1.25 / 5]);
  await complete("0");
  expect(shown()).toEqual([`${LABEL} 1 complete`, 1.25 / 5]);
  await fail("2");
  expect(shown()).toEqual([`${LABEL} 1 complete`, 2.25 / 5]);
  stop();
  await fail("1", STOPPED);
  await complete("3");
  expect(shown()).toEqual([`${LABEL} 2 complete`, 3.25 / 5]);
  await fail("4", STOPPED);
  await done;
});

it("shows the amounts for a folder with one file", async () => {
  const { done } = await start(1);
  expect(tasks()).toMatchObject([{ label: LABEL, progress: undefined }]);
  progress("0", 512, 1024);
  expect(tasks()).toMatchObject([{ label: `${LABEL} 512 B of 1.0 KiB`, progress: 0.5 }]);
  await complete("0");
  await done;
});
