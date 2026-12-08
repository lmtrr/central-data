import { invoke } from "@tauri-apps/api/core";

export function callSidecar<T>(
  method: string,
  params: Record<string, unknown>,
  connectionId?: string,
): Promise<T> {
  return invoke<T>("sidecar_call", { method, params, connectionId: connectionId ?? null });
}
