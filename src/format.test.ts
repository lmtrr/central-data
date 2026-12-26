import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { counted, formatBytes, formatDuration, formatTime, formatUsage, parseDateTimeInput, statusLabel, statusTone, toDateTimeInput } from "./format";
import { setSetting } from "./store";

const systemZone = process.env.TZ;

function useZone(zone: string) {
  process.env.TZ = zone;
}

afterEach(() => {
  if (systemZone === undefined) delete process.env.TZ;
  else process.env.TZ = systemZone;
  setSetting("timeZone", "local");
});

const NOON_UTC = Date.UTC(2026, 0, 10, 12);

describe.each([
  ["UTC", "2026-01-10T12:00"],
  ["Asia/Ho_Chi_Minh", "2026-01-10T19:00"],
  ["America/New_York", "2026-01-10T07:00"],
])("date and time inputs on a computer in %s", (zone, localNoon) => {
  beforeEach(() => { useZone(zone); });

  it("use the local time by default", () => {
    expect(toDateTimeInput(NOON_UTC)).toBe(localNoon);
    expect(parseDateTimeInput(localNoon)).toBe(NOON_UTC);
  });

  it("use UTC when the settings show UTC", () => {
    setSetting("timeZone", "utc");
    expect(toDateTimeInput(NOON_UTC)).toBe("2026-01-10T12:00");
    expect(parseDateTimeInput("2026-01-10T12:00")).toBe(NOON_UTC);
    expect(parseDateTimeInput(formatTime(NOON_UTC).replace(" ", "T"))).toBe(NOON_UTC);
  });

  it("keep the seconds", () => {
    const time = NOON_UTC + 5_000;
    expect(toDateTimeInput(time)).toBe(`${localNoon}:05`);
    expect(parseDateTimeInput(`${localNoon}:05`)).toBe(time);
  });
});

it("uses the summer time and the winter time of the local zone", () => {
  useZone("America/New_York");
  const beforeChange = Date.UTC(2026, 2, 8, 6, 59);
  const afterChange = Date.UTC(2026, 2, 8, 7);
  expect(toDateTimeInput(beforeChange)).toBe("2026-03-08T01:59");
  expect(toDateTimeInput(afterChange)).toBe("2026-03-08T03:00");
  expect(parseDateTimeInput("2026-03-08T01:59")).toBe(beforeChange);
  expect(parseDateTimeInput("2026-03-08T03:00")).toBe(afterChange);
});

it("reads a time that the change to summer time skips as UTC when the settings show UTC", () => {
  useZone("America/New_York");
  setSetting("timeZone", "utc");
  expect(parseDateTimeInput("2026-03-08T02:30")).toBe(Date.UTC(2026, 2, 8, 2, 30));
});

it("keeps four digits in the year, because the user types the year digit by digit", () => {
  setSetting("timeZone", "utc");
  expect(toDateTimeInput(parseDateTimeInput("0202-01-10T12:00"))).toBe("0202-01-10T12:00");
});

it("gives no time for an empty input", () => {
  expect(toDateTimeInput(null)).toBe("");
  expect(parseDateTimeInput("")).toBeNull();
  setSetting("timeZone", "utc");
  expect(parseDateTimeInput("")).toBeNull();
});

it("shows a duration of 24 hours or more in days and hours", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  expect([24 * hour - minute, 24 * hour, 84 * hour + 51 * minute].map(formatDuration)).toEqual(["23 h 59 min", "1 d", "3 d 12 h"]);
});

it("writes the unit of a usage one time when both values have the same unit", () => {
  const MIB = 1024 ** 2;
  expect(formatUsage(12 * MIB, 64 * MIB, formatBytes)).toBe("12.0 / 64.0 MiB");
  expect(formatUsage(12, 64 * MIB, formatBytes)).toBe("12 B / 64.0 MiB");
  expect(formatUsage(3, 8)).toBe("3 / 8");
  expect(formatUsage(3, null)).toBe("3 / —");
  expect(formatUsage(null, undefined)).toBeNull();
});

it("splits the words of a status in camel case", () => {
  expect(statusLabel("CompletingRebalance")).toBe("Completing rebalance");
});

it("goes to the next unit when the rounded value reaches it", () => {
  expect(formatDuration(59_940)).toBe("59.9 s");
  expect(formatDuration(59_960)).toBe("1 min");
  expect(formatDuration(999.6)).toBe("1.0 s");
  expect(formatBytes(1024 ** 2 - 10)).toBe("1.0 MiB");
  expect(formatBytes(1023.9 * 1024)).toBe("1023.9 KiB");
});

it("shows very large sizes in PiB", () => {
  expect(formatBytes(5 * 1024 ** 5)).toBe("5.0 PiB");
});

it("gives a count with its word in the correct form", () => {
  expect([0, 1, 1200].map((n) => counted(n, "row"))).toEqual(["0 rows", "1 row", `${(1200).toLocaleString()} rows`]);
});

it("shows a Spark task that gets its result as a task that runs", () => {
  expect(statusTone("GET RESULT")).toBe("running");
  expect(statusLabel("GET RESULT")).toBe("Get result");
});

it("shows a change that is not complete as pending", () => {
  // Flink writes CANCELLING for a job and CANCELING for a task.
  for (const status of ["CANCELLING", "CANCELING", "RESIZING"]) expect(statusTone(status)).toBe("pending");
});

it("does not show a skipped stage as a stage that waits", () => {
  expect(statusTone("SKIPPED")).toBe("neutral");
});
