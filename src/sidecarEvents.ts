import { listen } from "@tauri-apps/api/event";

const NOTIFICATION_EVENT = "sidecar-notification";
export const SIDECAR_EXIT_METHOD = "sidecar.exit";

export interface SidecarNotification {
  method: string;
  params: unknown;
}

type Handler = (params: unknown) => void;

const handlers = new Map<string, Set<Handler>>();
let listening: Promise<unknown> | undefined;

export function dispatchSidecarNotification(notification: SidecarNotification): void {
  handlers.get(notification.method)?.forEach((handler) => handler(notification.params));
}

export function listenToSidecar(): Promise<unknown> {
  listening ??= listen<SidecarNotification>(NOTIFICATION_EVENT, (event) => dispatchSidecarNotification(event.payload))
    .catch((e) => { listening = undefined; throw e; });
  return listening;
}

export function onSidecarNotification<T>(method: string, handler: (params: T) => void): () => void {
  const forMethod = handlers.get(method) ?? new Set<Handler>();
  handlers.set(method, forMethod);
  forMethod.add(handler as Handler);
  return () => { forMethod.delete(handler as Handler); };
}
