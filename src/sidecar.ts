import { invoke } from "@tauri-apps/api/core";
import { withoutProtocolCode } from "./errorText";

export async function callSidecar<T>(
  method: string,
  params: Record<string, unknown>,
  connectionId?: string,
): Promise<T> {
  try {
    return await invoke<T>("sidecar_call", { method, params, connectionId: connectionId ?? null });
  } catch (reason) {
    throw typeof reason === "string" ? withoutProtocolCode(reason) : reason;
  }
}
