import { describe, expect, it } from "vitest";
import { createSaveQueue } from "./saveQueue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("save queue", () => {
  it("can save on WebKit without Promise.withResolvers", async () => {
    const original = Promise.withResolvers;
    try {
      Object.defineProperty(Promise, "withResolvers", { value: undefined });
      let saved = false;
      await createSaveQueue(async () => { saved = true; })();
      expect(saved).toBe(true);
    } finally {
      Object.defineProperty(Promise, "withResolvers", { value: original });
    }
  });
  it("does not lose an edit queued as the previous save completes", async () => {
    const gate = deferred();
    let calls = 0;
    const request = createSaveQueue(() => { calls++; return gate.promise; });
    const first = request();
    const last = gate.promise.then(request);
    gate.resolve();
    await Promise.all([first, last]);
    expect(calls).toBe(2);
  });

  it("runs one save at a time and merges the requests that arrive during a save", async () => {
    const gates = [deferred(), deferred()];
    let started = 0;
    let active = 0;
    let maxActive = 0;
    const request = createSaveQueue(async () => {
      const gate = gates[started++];
      active++;
      maxActive = Math.max(maxActive, active);
      await gate.promise;
      active--;
    });

    const first = request();
    void request();
    void request();
    expect(started).toBe(1);

    gates[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(2);

    gates[1].resolve();
    await first;
    expect(started).toBe(2);
    expect(maxActive).toBe(1);
  });

  it("accepts a new request after a save fails", async () => {
    let calls = 0;
    const request = createSaveQueue(async () => {
      calls++;
      if (calls === 1) throw new Error("HTTP 500");
    });
    await expect(request()).rejects.toThrow("HTTP 500");
    await request();
    expect(calls).toBe(2);
  });
});
