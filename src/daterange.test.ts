import { describe, expect, it } from "vitest";
import { liveBounds, presetRange, rangeLabel } from "./daterange";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

describe("presetRange", () => {
  it("returns an open range for 'any'", () => {
    expect(presetRange("any", NOW)).toEqual({ preset: "any", from: null, to: null });
  });
  it("returns a one-hour window for 'hour'", () => {
    expect(presetRange("hour", NOW)).toEqual({ preset: "hour", from: NOW - 3_600_000, to: NOW });
  });
  it("returns a 24-hour window for 'day'", () => {
    expect(presetRange("day", NOW)).toEqual({ preset: "day", from: NOW - 86_400_000, to: NOW });
  });
  it("returns a 7-day window for 'week'", () => {
    expect(presetRange("week", NOW)).toEqual({ preset: "week", from: NOW - 7 * 86_400_000, to: NOW });
  });
  it("returns a 30-day window for 'month'", () => {
    expect(presetRange("month", NOW)).toEqual({ preset: "month", from: NOW - 30 * 86_400_000, to: NOW });
  });
  it("returns the custom bounds and swaps a reversed range", () => {
    expect(presetRange("custom", NOW, 500, 100)).toEqual({ preset: "custom", from: 100, to: 500 });
    expect(presetRange("custom", NOW, null, 100)).toEqual({ preset: "custom", from: null, to: 100 });
  });
});

describe("liveBounds", () => {
  it("moves a preset window with the clock and leaves its end open", () => {
    const later = NOW + 3_600_000;
    expect(liveBounds(presetRange("day", NOW), later)).toEqual({ from: later - 86_400_000, to: null });
  });
  it("keeps the fixed bounds of a custom range", () => {
    expect(liveBounds({ preset: "custom", from: 100, to: 500 }, NOW)).toEqual({ from: 100, to: 500 });
  });
  it("has no bounds for 'any'", () => {
    expect(liveBounds(presetRange("any", NOW), NOW)).toEqual({ from: null, to: null });
  });
});

describe("rangeLabel", () => {
  it("labels a custom range with the local dates that the user picked", () => {
    const from = new Date(2026, 11, 7, 0, 30).getTime();
    const to = new Date(2026, 11, 8, 23, 30).getTime();
    expect(rangeLabel({ preset: "custom", from, to })).toBe("2026-12-07 – 2026-12-08");
  });
});
