import { afterEach, expect, it, vi } from "vitest";
import { formatRunTime, executionTime, recordRuns, watchRun } from "./execution";

afterEach(() => { vi.useRealTimers(); });

it("can queue and cancel a run on WebKit without Promise.withResolvers", async () => {
  const original = Promise.withResolvers;
  try {
    Object.defineProperty(Promise, "withResolvers", { value: undefined });
    const run = watchRun({ id: "a" }, vi.fn());
    run.cancel();
    expect(await run.promise).toBe("ABORT");
  } finally {
    Object.defineProperty(Promise, "withResolvers", { value: original });
  }
});

it("ignores stale results and finishes through REST after live updates stop", async () => {
  vi.useFakeTimers();
  const old = { id: "a", status: "FINISHED", dateStarted: "2026-12-01T00:00:00Z" };
  const check = vi.fn().mockResolvedValueOnce(old).mockResolvedValueOnce({ ...old, dateStarted: "2026-12-01T00:00:10Z" });
  const run = watchRun(old, check);
  run.observe({ id: "b", status: "RUNNING" });
  run.observe(old);
  await vi.advanceTimersByTimeAsync(6100);
  expect(check).toHaveBeenCalledTimes(2);
  expect(await run.promise).toBe("FINISHED");
  expect(vi.getTimerCount()).toBe(0);
});

it("recovers from one interrupted status request without submitting again", async () => {
  vi.useFakeTimers();
  const check = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ id: "a", status: "FINISHED" });
  const run = watchRun({ id: "a", status: "READY" }, check);
  await vi.advanceTimersByTimeAsync(6100);
  expect(await run.promise).toBe("FINISHED");
  expect(check).toHaveBeenCalledTimes(2);
});

it("stops the queue after three failed status checks even for an active job", async () => {
  vi.useFakeTimers();
  const check = vi.fn().mockRejectedValue(new Error("offline"));
  const run = watchRun({ id: "a" }, check);
  run.observe({ id: "a", status: "RUNNING" });
  await vi.advanceTimersByTimeAsync(12000);
  expect(await run.promise).toBe("UNKNOWN");
  expect(check).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("ignores an old REST completion if live progress arrived during the request", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<{ id: string; status: string }>();
  const before = { id: "a", status: "FINISHED" };
  const run = watchRun(before, () => pending.promise);
  await vi.advanceTimersByTimeAsync(3000);
  run.observe({ id: "a", status: "RUNNING" });
  pending.resolve(before);
  await vi.advanceTimersByTimeAsync(1);
  run.observe({ id: "a", status: "ERROR" });
  expect(await run.promise).toBe("ERROR");
});

it("does not advance on the previous attempt after observing a newer start", async () => {
  const old = { id: "a", status: "FINISHED", dateStarted: "old", dateFinished: "end" };
  const run = watchRun(old, vi.fn());
  run.observe({ id: "a", status: "RUNNING", dateStarted: "new" });
  run.observe(old);
  run.observe({ id: "a", status: "ERROR", dateStarted: "new", dateFinished: "later" });
  expect(await run.promise).toBe("ERROR");
});

it("does not continue when the server never acknowledges a new run", async () => {
  vi.useFakeTimers();
  const old = { id: "a", status: "FINISHED" };
  const run = watchRun(old, async () => old);
  await vi.advanceTimersByTimeAsync(61000);
  expect(await run.promise).toBe("UNKNOWN");
});

it("stops after repeated replies for a different paragraph", async () => {
  vi.useFakeTimers();
  const check = vi.fn().mockResolvedValue({ id: "b", status: "FINISHED" });
  const run = watchRun({ id: "a" }, check);
  run.observe({ id: "a", status: "RUNNING" });
  await vi.advanceTimersByTimeAsync(13000);
  run.cancel();
  expect(await run.promise).toBe("UNKNOWN");
});

it("ignores an earlier attempt even when it differs from the last known attempt", async () => {
  const run = watchRun({ id: "a", status: "FINISHED", dateStarted: "2026-01-02T00:00:00Z" }, vi.fn());
  run.observe({ id: "a", status: "FINISHED", dateStarted: "2026-01-01T00:00:00Z" });
  run.observe({ id: "a", status: "ERROR", dateStarted: "2026-01-03T00:00:00Z" });
  expect(await run.promise).toBe("ERROR");
});

it("stops waiting for a start when the first status call stalls", async () => {
  vi.useFakeTimers();
  const run = watchRun({ id: "a" }, () => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(61000);
  run.cancel();
  expect(await run.promise).toBe("UNKNOWN");
});

it("ends a run that could not start, although only the date of the change is new", async () => {
  vi.useFakeTimers();
  const old = { id: "a", status: "ERROR", dateUpdated: "2026-12-01T00:00:00" };
  const check = vi.fn().mockResolvedValue({ ...old, dateUpdated: "2026-12-01T00:00:10" });
  const run = watchRun(old, check);
  await vi.advanceTimersByTimeAsync(3100);
  run.accepted();
  await vi.advanceTimersByTimeAsync(3000);
  expect(await Promise.race([run.promise, "waiting"])).toBe("ERROR");
  expect(check).toHaveBeenCalledTimes(2);
});

it("shows elapsed time only for finished attempts with valid dates", () => {
  const cell = { id: "a", status: "FINISHED", dateStarted: "2026-12-12 20:08:37.311", dateFinished: "2026-12-12 20:08:44.568" };
  expect(executionTime(cell)).toBe(7257);
  expect(executionTime({ ...cell, status: "PENDING" })).toBeNull();
  expect(executionTime({ ...cell, dateFinished: "invalid" })).toBeNull();
});

it("does not show zero for a run that is shorter than the clock of Zeppelin", () => {
  expect([formatRunTime(0), formatRunTime(2000)]).toEqual(["< 1 s", "2.0 s"]);
});

it("records a run one time when the saved history has another date format", () => {
  const saved = recordRuns([], [{ id: "a", status: "FINISHED", dateStarted: "Dec 24, 2026, 2:25:16 PM", dateFinished: "Dec 24, 2026, 2:25:19 PM" }]);
  const same = { id: "a", status: "FINISHED", dateStarted: "2026-12-24T14:25:16", dateFinished: "2026-12-24T14:25:19" };
  expect(recordRuns(saved, [same])).toEqual(saved);
});
