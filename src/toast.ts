import { createSignal } from "solid-js";

export interface Toast {
  id: number;
  kind: "error" | "success" | "info" | "progress";
  text: string;
}

let nextId = 1;
const TOAST_TTL_MS = 6000;

export const [toasts, setToasts] = createSignal<Toast[]>([]);

export function dismissToast(id: number): void {
  setToasts((list) => list.filter((t) => t.id !== id));
}

// An error stays until the user closes it. A progress toast stays until its work ends.
const TIMED_KINDS: Toast["kind"][] = ["success", "info"];

export function pushToast(kind: Toast["kind"], text: string): number {
  const id = nextId++;
  setToasts((list) => [...list, { id, kind, text }]);
  if (TIMED_KINDS.includes(kind)) {
    setTimeout(() => dismissToast(id), TOAST_TTL_MS);
  }
  return id;
}

export const toastError = (text: unknown): void => { pushToast("error", String(text)); };
export const toastSuccess = (text: string): void => { pushToast("success", text); };
