import { describe, expect, it } from "vitest";
import { glyphIcons, isExecuting, isTerminal, noteStatus } from "./runState";

it("offers Run for a fresh READY cell and Cancel only during execution", () => {
  for (const status of ["READY", "FINISHED", "ERROR", "ABORT", null]) expect(isExecuting(status)).toBe(false);
  for (const status of ["PENDING", "RUNNING"]) expect(isExecuting(status)).toBe(true);
});

describe("isTerminal", () => {
  it("is true only for finished states", () => {
    expect(isTerminal("FINISHED")).toBe(true);
    expect(isTerminal("error")).toBe(true);
    expect(isTerminal("ABORT")).toBe(true);
    expect(isTerminal("RUNNING")).toBe(false);
    expect(isTerminal("PENDING")).toBe(false);
    expect(isTerminal(null)).toBe(false);
  });
});

describe("glyphIcons", () => {
  it("maps each paragraph status to a state icon and a hover icon", () => {
    expect(glyphIcons("FINISHED")).toEqual({ state: "check", hover: "play" });
    expect(glyphIcons("ERROR")).toEqual({ state: "x", hover: "play" });
    expect(glyphIcons("RUNNING")).toEqual({ state: "spin", hover: "stop" });
    expect(glyphIcons("PENDING")).toEqual({ state: "clock", hover: null });
    expect(glyphIcons("READY")).toEqual({ state: "play", hover: null });
    expect(glyphIcons(undefined)).toEqual({ state: "play", hover: null });
  });
});

describe("noteStatus", () => {
  const j = (status: string, progress?: string) => ({ id: "x", status, progress }) as never;
  it("reports running from the flag or running paragraphs, with progress", () => {
    expect(noteStatus([j("FINISHED"), j("RUNNING", "45"), j("READY")], false))
      .toEqual({ running: true, runningCount: 1, total: 3, errorIndex: -1, progress: 45 });
    expect(noteStatus([j("FINISHED")], true).running).toBe(true);
    expect(noteStatus([j("FINISHED")], false).running).toBe(false);
  });
  it("reports the first error in server order when idle", () => {
    const s = noteStatus([j("FINISHED"), j("ERROR"), j("ERROR")], false);
    expect(s.errorIndex).toBe(1);
  });
});
