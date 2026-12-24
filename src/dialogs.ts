import { createSignal } from "solid-js";

interface DialogOptions {
  edits?: { label: string; before: string; after: string }[];
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
}

export interface PromptOptions extends DialogOptions {
  initialValue?: string;
  placeholder?: string;
  /** Gets the trimmed value. The dialog stays open and shows the returned text as an error. */
  problem?: (value: string) => string | null;
}

export type DialogRequest =
  | (DialogOptions & { kind: "confirm" })
  | (PromptOptions & { kind: "prompt" });

type DialogAnswer = string | true | null;

export const [dialogRequest, setDialogRequest] = createSignal<DialogRequest | null>(null);

let settle: ((answer: DialogAnswer) => void) | null = null;

export function resolveDialog(answer: DialogAnswer): void {
  const pending = settle;
  settle = null;
  setDialogRequest(null);
  pending?.(answer);
}

function ask(request: DialogRequest): Promise<DialogAnswer> {
  resolveDialog(null);
  return new Promise((resolve) => {
    settle = resolve;
    setDialogRequest(request);
  });
}

export async function confirmDialog(options: DialogOptions): Promise<boolean> {
  return (await ask({ ...options, kind: "confirm" })) === true;
}

export async function promptDialog(options: PromptOptions): Promise<string | null> {
  const answer = await ask({ ...options, kind: "prompt" });
  return typeof answer === "string" ? answer : null;
}

export const confirmDiscard = () =>
  confirmDialog({ title: "Discard your changes?", confirmLabel: "Discard", danger: true });
