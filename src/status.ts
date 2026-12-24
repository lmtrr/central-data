import { errorText } from "./errorText";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

export type MessageKind = "error" | "success" | "info";

export interface Message {
  id: number;
  kind: MessageKind;
  text: string;
  at: number;
  // The status bar shows a live message. The notification list keeps a message after that.
  live: boolean;
}

export interface TaskState {
  label: string;
  // A fraction from 0 to 1. A task with no progress value has an unknown duration.
  progress?: number;
}

export interface Task extends TaskState {
  id: number;
  stop?: () => void;
  stopping?: boolean;
}

const MESSAGE_TTL_MS = 6000;
const MESSAGE_LIMIT = 100;
const STOPPING_LABEL = "Stopping…";

let nextId = 1;

const [messageList, setMessageList] = createSignal<Message[]>([]);
const [taskList, setTaskList] = createSignal<Task[]>([]);
const [loadingCount, setLoadingCount] = createSignal(0);

export const messages = messageList;
export const tasks = taskList;
export const loading = (): boolean => loadingCount() > 0;

export const currentMessage = (): Message | undefined => messageList().findLast((m) => m.live);
export const unreadErrorCount = (): number => messageList().filter((m) => m.live && m.kind === "error").length;

export function acknowledgeMessage(id: number): void {
  setMessageList((list) => list.map((m) => (m.id === id && m.live ? { ...m, live: false } : m)));
}

export function acknowledgeError(text: string): void {
  setMessageList((list) => list.map((m) => (m.live && m.kind === "error" && m.text === text ? { ...m, live: false } : m)));
}

export function acknowledgeAllMessages(): void {
  setMessageList((list) => list.map((m) => (m.live ? { ...m, live: false } : m)));
}

export function removeMessage(id: number): void {
  setMessageList((list) => list.filter((m) => m.id !== id));
}

export function clearMessages(): void {
  setMessageList([]);
}

// An error stays in the status bar until the user reads it. Other messages go away after a short time.
// A message that is the same as the newest message replaces it, so a failure that repeats does not fill the list.
export function report(kind: MessageKind, text: string): number {
  const id = nextId++;
  setMessageList((list) => {
    const newest = list.at(-1);
    const repeated = newest?.kind === kind && newest.text === text;
    return [...(repeated ? list.slice(0, -1) : list), { id, kind, text, at: Date.now(), live: true }].slice(-MESSAGE_LIMIT);
  });
  if (kind !== "error") setTimeout(() => acknowledgeMessage(id), MESSAGE_TTL_MS);
  return id;
}

export const reportError = (reason: unknown): void => { report("error", errorText(reason)); };
export const reportSuccess = (text: string): void => { report("success", text); };
export const reportInfo = (text: string): void => { report("info", text); };

export function startTask(label: string, progress?: number, stop?: () => void): number {
  const id = nextId++;
  setTaskList((list) => [...list, { id, label, progress, stop }]);
  return id;
}

export function updateTask(id: number, state: Partial<TaskState>): void {
  setTaskList((list) => list.map((t) => (t.id === id ? { ...t, ...state } : t)));
}

export const taskLabel = (task: Task): string => (task.stopping ? STOPPING_LABEL : task.label);

export function stopTask(id: number): void {
  const task = taskList().find((t) => t.id === id);
  if (!task?.stop || task.stopping) return;
  setTaskList((list) => list.map((t) => (t.id === id ? { ...t, stopping: true } : t)));
  task.stop();
}

export function endTask(id: number): void {
  setTaskList((list) => list.filter((t) => t.id !== id));
}

export async function runTask<T>(label: string, work: () => Promise<T>): Promise<T> {
  const id = startTask(label);
  try {
    return await work();
  } finally {
    endTask(id);
  }
}

// Shows a task in the status bar while `state` gives a value. Call it in a component.
export function trackTask(state: () => TaskState | null): void {
  const active = createMemo(() => state() !== null);
  createEffect(() => {
    if (!active()) return;
    const first = untrack(state);
    if (!first) return;
    const id = startTask(first.label, first.progress);
    createEffect(() => {
      const next = state();
      if (next) updateTask(id, { label: next.label, progress: next.progress });
    });
    onCleanup(() => endTask(id));
  });
}

// Shows the loading indicator of the status bar while `isLoading` is true. Call it in a component.
export function trackLoading(isLoading: () => boolean | undefined): void {
  const active = createMemo(() => isLoading() === true);
  createEffect(() => {
    if (!active()) return;
    setLoadingCount((n) => n + 1);
    onCleanup(() => setLoadingCount((n) => n - 1));
  });
}
