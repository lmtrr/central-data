import { invoke } from "@tauri-apps/api/core";
import { errorText, withoutProtocolCode } from "./errorText";
import { acknowledgeError } from "./status";

const CONNECTION_FAILURE = /^Cannot (connect to|reach) /;

// One connection can have more than one server, so a success clears only the failures of the same method.
const connectionFailures = new Map<string, Set<string>>();

const callKey = (connectionId: string, method: string): string => `${connectionId} ${method}`;

function rememberConnectionFailure(key: string, reason: unknown): void {
  const text = errorText(reason);
  if (!CONNECTION_FAILURE.test(text)) return;
  connectionFailures.set(key, (connectionFailures.get(key) ?? new Set()).add(text));
}

function acknowledgeConnectionFailures(key: string): void {
  connectionFailures.get(key)?.forEach(acknowledgeError);
  connectionFailures.delete(key);
}

export async function callSidecar<T>(
  method: string,
  params: Record<string, unknown>,
  connectionId?: string,
): Promise<T> {
  try {
    const result = await invoke<T>("sidecar_call", { method, params, connectionId: connectionId ?? null });
    if (connectionId) acknowledgeConnectionFailures(callKey(connectionId, method));
    return result;
  } catch (reason) {
    const error = typeof reason === "string" ? withoutProtocolCode(reason) : reason;
    if (connectionId) rememberConnectionFailure(callKey(connectionId, method), error);
    throw error;
  }
}
