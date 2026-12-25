import { setting } from "./store";

const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (!Number.isFinite(ms)) return "—";
  if (ms < 0) return "—";
  if (Math.round(ms) < MS_PER_SECOND) return `${Math.round(ms)} ms`;
  const seconds = (ms / MS_PER_SECOND).toFixed(1);
  if (Number(seconds) < SECONDS_PER_MINUTE) return `${seconds} s`;
  const totalSeconds = Math.max(SECONDS_PER_MINUTE, Math.floor(ms / MS_PER_SECOND));
  const minutes = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds % 60;
  if (minutes < 60) return remSeconds === 0 ? `${minutes} min` : `${minutes} min ${remSeconds} s`;
  const hours = Math.floor(minutes / 60);
  if (hours >= HOURS_PER_DAY) {
    const days = Math.floor(hours / HOURS_PER_DAY);
    const remHours = hours % HOURS_PER_DAY;
    return remHours === 0 ? `${days} d` : `${days} d ${remHours} h`;
  }
  const remMinutes = minutes % 60;
  return remMinutes === 0 ? `${hours} h` : `${hours} h ${remMinutes} min`;
}

/** The text for a copy or an export. From one day, it also has the minutes that the short form drops. */
export function formatExactDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / MS_PER_MINUTE);
  const totalHours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  if (!Number.isFinite(ms) || totalHours < HOURS_PER_DAY) return formatDuration(ms);
  return `${Math.floor(totalHours / HOURS_PER_DAY)} d ${totalHours % HOURS_PER_DAY} h ${totalMinutes % MINUTES_PER_HOUR} min`;
}

export function formatDurationNs(ns: number | null | undefined): string {
  if (ns == null || !Number.isFinite(ns)) return "—";
  return formatDuration(ns / 1e6);
}

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
const UNIT_SIZE = 1024;

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 0) return "—";
  if (bytes < UNIT_SIZE) return `${bytes} B`;
  let value = bytes;
  let unit = 0;
  while (Number(value.toFixed(1)) >= UNIT_SIZE && unit < UNITS.length - 1) {
    value /= UNIT_SIZE;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** For example "12.0 / 64.0 GiB". The used part has its own unit only when the units are different. */
export function formatUsage(
  used: number | null | undefined, total: number | null | undefined, format: (value: number) => string = String,
): string | null {
  if (used == null && total == null) return null;
  const [usedText, totalText] = [used, total].map((value) => (value == null ? "—" : format(value)));
  const unit = / \S+$/.exec(totalText)?.[0];
  return `${unit && usedText.endsWith(unit) ? usedText.slice(0, -unit.length) : usedText} / ${totalText}`;
}

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}

export const counted = (n: number, word: string, plural = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : plural}`;

export const showsUtc = () => setting<string>("timeZone", "local") === "utc";

// An input of the type datetime-local accepts only years with four digits or more.
const padYear = (year: number) => String(year).padStart(4, "0");

export function formatTime(value: string | number | Date | null | undefined): string {
  if (value == null || value === "") return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  if (showsUtc()) {
    return `${padYear(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
      `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  }
  return localClock(date);
}

const localClock = (date: Date) =>
  `${padYear(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
  `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

export const SERVER_CLOCK_HINT = "The clock of the Zeppelin server shows this time.";

/** Shows a time of parseZeppelinDate as the server wrote it. Its time zone is not known. */
export const formatServerClock = (ms: number) => localClock(new Date(ms));

/** The value of a datetime-local input in the time zone of the settings. */
export function toDateTimeInput(ms: number | null): string {
  if (ms == null) return "";
  // The browser also removes seconds that are zero. An equal value keeps the cursor of the user.
  return formatTime(ms).replace(" ", "T").replace(/(T\d\d:\d\d):00$/, "$1");
}

/** Reads the value of a datetime-local input in the time zone of the settings. */
export function parseDateTimeInput(value: string): number | null {
  const ms = Date.parse(showsUtc() ? `${value}Z` : value);
  return Number.isNaN(ms) ? null : ms;
}

export function statusLabel(status: string): string {
  const words = status.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type StatusTone = "success" | "error" | "running" | "pending" | "neutral";

export function statusTone(status: string | null | undefined): StatusTone {
  switch ((status ?? "").toUpperCase()) {
    case "SUCCEEDED":
    case "SUCCESS":
    case "COMPLETE":
    case "COMPLETED":
    case "FINISHED":
    case "ACTIVE":
    case "ALIVE":
      return "success";
    case "FAILED":
    case "FAILING":
    case "ERROR":
    case "KILLED":
    case "DEAD":
    case "TERMINATED_WITH_ERRORS":
    case "ARRESTED":
    case "UNHEALTHY":
    case "LOST":
      return "error";
    case "RUNNING":
    case "GET_RESULT":
    case "IN_PROGRESS":
      return "running";
    case "PENDING":
    case "WAITING":
    case "RELAUNCHING":
    case "ACCEPTED":
    case "SUBMITTED":
    case "CREATED":
    case "INITIALIZING":
    case "SCHEDULED":
    case "DEPLOYING":
    case "RESTARTING":
    case "SKIPPED":
    case "STARTING":
    case "BOOTSTRAPPING":
    case "PROVISIONING":
    case "TERMINATING":
    case "CANCEL_PENDING":
    case "NEW":
    case "NEW_SAVING":
    case "CANCELLING":
    case "DECOMMISSIONING":
      return "pending";
    default:
      return "neutral";
  }
}

export interface AppAttempt {
  attemptId?: string;
  startTime?: number | null;
  endTime?: number | null;
  lastUpdated?: number | null;
  duration?: number | null;
  sparkUser?: string;
  completed?: boolean;
  appSparkVersion?: string;
}

export interface SparkApplication {
  id: string;
  name: string;
  attempts: AppAttempt[];
}

export interface TimeBounds {
  from: number | null;
  to: number | null;
}

export interface AppFilter {
  text: string;
  states: Set<"RUNNING" | "COMPLETED">;
  limit: number | null;
  started?: TimeBounds;
  finished?: TimeBounds;
}

function inBounds(ms: number | null | undefined, bounds: TimeBounds | undefined): boolean {
  if (!bounds) return true;
  if (bounds.from == null && bounds.to == null) return true;
  if (ms == null) return false;
  if (bounds.from != null && ms < bounds.from) return false;
  if (bounds.to != null && ms > bounds.to) return false;
  return true;
}

export function latestAttempt(app: SparkApplication): AppAttempt | undefined {
  return app.attempts[0];
}

export function elapsed(start: number | null | undefined, end: number | null | undefined, running: boolean): number | null {
  if (start == null) return null;
  if (end != null) return end - start;
  return running ? Date.now() - start : null;
}

export const attemptDuration = (attempt: AppAttempt) =>
  attempt.duration ?? elapsed(attempt.startTime, attempt.endTime, !attempt.completed);

export function appStatus(app: SparkApplication): string {
  const latest = latestAttempt(app);
  if (!latest) return "UNKNOWN";
  return latest.completed ? "COMPLETED" : "RUNNING";
}

export function sortApps(apps: SparkApplication[]): SparkApplication[] {
  return [...apps].sort(
    (a, b) => (latestAttempt(b)?.startTime ?? 0) - (latestAttempt(a)?.startTime ?? 0),
  );
}

export function filterApps(apps: SparkApplication[], filter: AppFilter): SparkApplication[] {
  const text = filter.text.trim().toLowerCase();
  const filtered = apps.filter((app) => {
    if (!filter.states.has(appStatus(app) as "RUNNING" | "COMPLETED")) return false;
    const latest = latestAttempt(app);
    if (!inBounds(latest?.startTime, filter.started)) return false;
    if (!inBounds(latest?.endTime, filter.finished)) return false;
    if (text === "") return true;
    return app.id.toLowerCase().includes(text)
      || app.name.toLowerCase().includes(text)
      || (latest?.sparkUser ?? "").toLowerCase().includes(text);
  });
  if (filter.limit == null) return filtered;
  return filtered.slice(0, filter.limit);
}
