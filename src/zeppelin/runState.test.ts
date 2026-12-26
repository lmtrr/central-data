import { describe, expect, it } from "vitest";
import { isExecuting, isTerminal, runProgress } from "./runState";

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

it("gives the progress of the first cell that runs", () => {
  const job = (status: string, progress?: string) => ({ id: "x", status, progress });
  expect(runProgress([job("FINISHED", "100"), job("RUNNING", " 45.4 "), job("RUNNING", "80")])).toBe(45);
  expect(runProgress([job("RUNNING", "?")])).toBeNull();
  expect(runProgress([job("FINISHED", "100")])).toBeNull();
});
