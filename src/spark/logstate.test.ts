import { describe, expect, it } from "vitest";
import { appendChunk, keepEnd, lineLevel, type LogState } from "./logstate";

const base: LogState = { start: 100, end: 200, text: "middle" };

describe("appendChunk", () => {
  it("appends a chunk that continues after the current end", () => {
    const next = appendChunk(base, { start: 200, end: 300, total: 300, text: "-tail" });
    expect(next).toEqual({ start: 100, end: 300, text: "middle-tail" });
  });
  it("drops the overlap when chunks intersect", () => {
    const next = appendChunk(base, { start: 190, end: 300, total: 300, text: "0123456789ABC" });
    expect(next).toEqual({ start: 100, end: 300, text: "middleABC" });
  });
  it("prepends a chunk that starts before the current start", () => {
    const next = appendChunk(base, { start: 0, end: 100, total: 300, text: "head-" });
    expect(next).toEqual({ start: 0, end: 200, text: "head-middle" });
  });
  it("ignores a fully contained chunk", () => {
    const next = appendChunk(base, { start: 120, end: 140, total: 300, text: "dd" });
    expect(next).toEqual(base);
  });
  it("counts the overlap in bytes, not in characters", () => {
    const next = appendChunk({ start: 0, end: 4, text: "\u00e9\u00e9" }, { start: 2, end: 7, total: 7, text: "\u00e9abc" });
    expect(next).toEqual({ start: 0, end: 7, text: "\u00e9\u00e9abc" });
  });
  it("keeps the full text of an earlier chunk that has a byte outside UTF-8", () => {
    const next = appendChunk(base, { start: 95, end: 100, total: 300, text: "caf\ufffd\n" });
    expect(next).toEqual({ start: 95, end: 200, text: "caf\ufffd\nmiddle" });
  });
  it("starts again when the chunk leaves a gap", () => {
    const next = appendChunk(base, { start: 250, end: 253, total: 253, text: "new" });
    expect(next).toEqual({ start: 250, end: 253, text: "new" });
  });
  it("starts again when the chunk ends before the current start", () => {
    const next = appendChunk(base, { start: 10, end: 13, total: 300, text: "old" });
    expect(next).toEqual({ start: 10, end: 13, text: "old" });
  });
  it("removes the oldest complete lines when a followed log becomes too long", () => {
    const line = "é".repeat(99) + "\n";
    const text = line.repeat(20_000);
    const bytes = 199 * 20_000;
    const next = keepEnd({ start: 0, end: bytes + 4, text: `${text}new\n` });
    expect(next.text).toBe(line.repeat(14_999) + "new\n");
    expect(next).toMatchObject({ start: 199 * 5_001, end: bytes + 4 });
    expect(keepEnd(next)).toBe(next);
  });

  it("seeds an empty state", () => {
    const next = appendChunk({ start: 0, end: 0, text: "" }, { start: 50, end: 60, total: 60, text: "x" });
    expect(next).toEqual({ start: 50, end: 60, text: "x" });
  });
});

describe("lineLevel", () => {
  it("classifies log lines by level keyword", () => {
    expect(lineLevel("26/12/03 14:31:16 ERROR Executor: boom")).toBe("error");
    expect(lineLevel("Caused by: java.lang.Exception")).toBe("error");
    expect(lineLevel("x WARN y")).toBe("warn");
    expect(lineLevel("x INFO y")).toBe("info");
    expect(lineLevel("x DEBUG y")).toBe("debug");
    expect(lineLevel("plain text")).toBe("none");
  });
  it("finds the names of exceptions and the level words of Python and Java logging", () => {
    const errors = ["java.lang.IllegalStateException: x", "ValueError: bad record", "Traceback (most recent call last):", "CRITICAL x", "SEVERE: x"];
    expect(errors.map(lineLevel)).toEqual(errors.map(() => "error"));
    expect(lineLevel("WARNING: x")).toBe("warn");
  });
  it("takes the first level word, and no exception name from a frame of a stack trace", () => {
    expect(lineLevel("26/12/03 14:31:16 INFO Retry: ERROR was a SocketException")).toBe("info");
    expect(lineLevel("\tat org.apache.spark.SparkException.wrap(SparkException.scala:3)")).toBe("none");
  });
});
