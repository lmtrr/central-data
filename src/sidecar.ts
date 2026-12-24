import { invoke } from "@tauri-apps/api/core";
import { errorText, withoutProtocolCode } from "./errorText";
import { acknowledgeError } from "./status";

const CONNECTION_FAILURE = /^Cannot (connect to|reach) /;

// The other values can change between two tries of the same action, for example the address of an edited connection.
const ITEM_PARAMS = new Set([
  "path", "key", "prefix", "folder",
  "database", "table", "topic", "groupId", "subject",
  "noteId", "paragraphId", "settingId", "repositoryId", "id", "name",
  "appId", "attemptId", "containerId", "executorId", "executionId", "stageId", "stageAttemptId",
  "jobId", "taskManagerId", "clusterId", "driverId", "file", "logType",
]);

// One connection can have more than one server, so a success clears only the failures of the same method and item.
const connectionFailures = new Map<string, Map<string, Set<string>>>();

const callKey = (connectionId: string, method: string): string => `${connectionId} ${method}`;

const itemKey = (params: Record<string, unknown>): string =>
  JSON.stringify(Object.entries(params).filter(([name]) => ITEM_PARAMS.has(name)).sort());

function rememberConnectionFailure(call: string, params: Record<string, unknown>, reason: unknown): void {
  const text = errorText(reason);
  if (!CONNECTION_FAILURE.test(text)) return;
  const items = connectionFailures.get(call) ?? new Map<string, Set<string>>();
  const item = itemKey(params);
  connectionFailures.set(call, items.set(item, (items.get(item) ?? new Set()).add(text)));
}

function acknowledgeConnectionFailures(call: string, params: Record<string, unknown>): void {
  const items = connectionFailures.get(call);
  if (!items) return;
  const item = itemKey(params);
  items.get(item)?.forEach(acknowledgeError);
  items.delete(item);
  if (!items.size) connectionFailures.delete(call);
}

export async function callSidecar<T>(
  method: string,
  params: Record<string, unknown>,
  connectionId?: string,
): Promise<T> {
  try {
    const result = await invoke<T>("sidecar_call", { method, params, connectionId: connectionId ?? null });
    if (connectionId) acknowledgeConnectionFailures(callKey(connectionId, method), params);
    return result;
  } catch (reason) {
    const error = typeof reason === "string" ? withoutProtocolCode(reason) : reason;
    if (connectionId) rememberConnectionFailure(callKey(connectionId, method), params, error);
    throw error;
  }
}
