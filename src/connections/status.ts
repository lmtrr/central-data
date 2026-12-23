import { errorText } from "../errorText";
import { createSignal } from "solid-js";
import { counted } from "../format";
import { endTask, report, startTask, updateTask } from "../status";
import { connectionById } from "../store";
import { connExtras } from "./params";
import { testConnection } from "./test";
import type { Connection } from "./types";

const MAX_PARALLEL_TESTS = 4;
const MAX_SHOWN_NAMES = 5;
const CHECKING_TEXT = "Checking…";
const REACHABLE_TEXT = "Connected.";

interface CheckResult { state: "success" | "error"; text: string }

export interface ConnectionCheck {
  state: CheckResult["state"] | "running";
  text: string;
  /** The settings that the test used. After an edit, the check does not apply to the connection. */
  content: string;
}

const [checks, setChecks] = createSignal<Record<string, ConnectionCheck>>({});

const contentOf = (conn: Connection) => JSON.stringify([conn.type, conn.url, conn.authType, connExtras(conn)]);

const setCheck = (id: string, check: ConnectionCheck) => setChecks((all) => ({ ...all, [id]: check }));

/** The last check of a connection. A disabled, removed or edited connection has none. */
export function connectionCheck(id: string): ConnectionCheck | undefined {
  const check = checks()[id];
  if (!check) return undefined;
  const conn = connectionById(id);
  if (!conn || conn.enabled === false || contentOf(conn) !== check.content) return undefined;
  return check;
}

const isRunning = (id: string) => connectionCheck(id)?.state === "running";

export const isChecking = (): boolean => Object.keys(checks()).some(isRunning);

/** Removes the last check. The result of a test that still runs is then ignored. */
export function forgetCheck(id: string): void {
  setChecks(({ [id]: _forgotten, ...others }) => others);
}

/** Replaces an old error after a view of the connection got data. */
export function markReachable(id: string): void {
  const check = connectionCheck(id);
  if (check?.state !== "error") return;
  setCheck(id, { ...check, state: "success", text: REACHABLE_TEXT });
}

function startCheck(id: string): ConnectionCheck | undefined {
  const conn = connectionById(id);
  if (!conn || conn.enabled === false || isRunning(id)) return undefined;
  const check: ConnectionCheck = { state: "running", text: CHECKING_TEXT, content: contentOf(conn) };
  setCheck(id, check);
  return check;
}

const resultOf = (conn: Connection): Promise<CheckResult> =>
  testConnection(conn).then(
    ({ text }) => ({ state: "success", text }),
    (reason) => ({ state: "error", text: errorText(reason) }),
  );

/** Tests the connection of a started check. There is no result if the check does not apply after the test. */
async function finishCheck(id: string, check: ConnectionCheck): Promise<CheckResult | undefined> {
  const conn = connectionById(id);
  if (!conn || connectionCheck(id) !== check) {
    if (checks()[id] === check) forgetCheck(id);
    return undefined;
  }
  const result = await resultOf(conn);
  if (checks()[id] !== check) return undefined;
  setCheck(id, { ...check, ...result });
  return connectionCheck(id) && result;
}

/** Tests one connection and shows the result as a message. */
export async function checkConnection(id: string): Promise<void> {
  const check = startCheck(id);
  if (!check) return;
  const result = await finishCheck(id, check);
  if (result) report(result.state, result.text);
}

let usedSlots = 0;
const waiting: (() => void)[] = [];

/** All groups of checks share the slots, so a second group does not add more tests at the same time. */
async function inSlot<T>(work: () => Promise<T>): Promise<T> {
  if (usedSlots < MAX_PARALLEL_TESTS) usedSlots += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else usedSlots -= 1;
  }
}

interface NamedResult extends CheckResult { name: string }

function shownNames(names: string[]): string {
  const shown = names.slice(0, MAX_SHOWN_NAMES).join(", ");
  const more = names.length - MAX_SHOWN_NAMES;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

function reportOne({ name, state, text }: NamedResult): void {
  report(state, state === "success" ? `The connection "${name}" works.` : `The connection "${name}" failed: ${text}`);
}

function reportResults(results: NamedResult[]): void {
  if (results.length === 0) return;
  if (results.length === 1) return reportOne(results[0]);
  const total = counted(results.length, "connection");
  const failed = results.filter(({ state }) => state === "error").map(({ name }) => name);
  if (failed.length === 0) report("success", `All ${total} work.`);
  else report("error", `${failed.length} of ${total} failed: ${shownNames(failed)}.`);
}

/** Tests the connections and shows one message for all of them. */
export async function checkConnections(ids: string[]): Promise<void> {
  const started = ids.flatMap((id) => {
    const check = startCheck(id);
    return check ? [{ id, check }] : [];
  });
  if (started.length === 0) return;
  const task = startTask(`Checking ${counted(started.length, "connection")}…`, 0);
  let done = 0;
  const results = await Promise.all(started.map(({ id, check }) => inSlot(async () => {
    const result = await finishCheck(id, check);
    done += 1;
    updateTask(task, { progress: done / started.length });
    return result && { ...result, name: connectionById(id)?.name ?? "" };
  })));
  endTask(task);
  reportResults(results.filter((result) => result !== undefined));
}
