import { describe, expect, it } from "vitest";
import { shouldNotify } from "./notify";

describe("shouldNotify", () => {
  const enabled = { enabled: true, thresholdSec: 60 };
  it("notifies when the run exceeds the threshold and the window is unfocused", () => {
    expect(shouldNotify(61_000, enabled, false, true)).toBe(true);
  });
  it("does not notify below the threshold", () => {
    expect(shouldNotify(59_000, enabled, false, true)).toBe(false);
  });
  it("does not notify when the window is focused and the tab is active", () => {
    expect(shouldNotify(120_000, enabled, true, true)).toBe(false);
  });
  it("notifies when focused but the tab is inactive", () => {
    expect(shouldNotify(120_000, enabled, true, false)).toBe(true);
  });
  it("respects disabled notifications", () => {
    expect(shouldNotify(120_000, { enabled: false, thresholdSec: 1 }, false, false)).toBe(false);
  });
  it("defaults to enabled with a 60 s threshold", () => {
    expect(shouldNotify(61_000, undefined, false, true)).toBe(true);
    expect(shouldNotify(10_000, undefined, false, true)).toBe(false);
  });
});
