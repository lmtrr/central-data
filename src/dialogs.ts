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
  /** Gets the text, without the spaces at its ends if the user changed it. The dialog stays open and shows the returned text as an error. */
  problem?: (value: string) => string | null;
}

export type DialogRequest =
  | (DialogOptions & { kind: "confirm" })
  | (PromptOptions & { kind: "prompt" });

type DialogAnswer = string | true | null;

interface OpenDialog {
  request: DialogRequest;
  settle: (answer: DialogAnswer) => void;
}

// More than one dialog shows only when an urgent question is above a different dialog.
const [shown, setShown] = createSignal<OpenDialog[]>([]);
let waiting: OpenDialog[] = [];

export const dialogRequests = (): DialogRequest[] => shown().map(({ request }) => request);
export const dialogRequest = (): DialogRequest | null => dialogRequests().at(-1) ?? null;

/** Answers the dialog on top, and then shows the next dialog that waits. */
export function resolveDialog(answer: DialogAnswer): void {
  const answered = shown().at(-1);
  if (!answered) return;
  const below = shown().slice(0, -1);
  setShown(below.length > 0 ? below : waiting.splice(0, 1));
  answered.settle(answer);
}

/** Answers all dialogs with no, also the dialogs that wait. */
export function dismissDialogs(): void {
  const dismissed = [...shown(), ...waiting];
  waiting = [];
  setShown([]);
  dismissed.forEach(({ settle }) => settle(null));
}

function ask(request: DialogRequest, atOnce = false): Promise<DialogAnswer> {
  return new Promise((settle) => {
    const dialog = { request, settle };
    if (atOnce || shown().length === 0) setShown((dialogs) => [...dialogs, dialog]);
    else waiting.push(dialog);
  });
}

export async function confirmDialog(options: DialogOptions): Promise<boolean> {
  return (await ask({ ...options, kind: "confirm" })) === true;
}

/** Shows the question above an open dialog. That dialog stays, and keeps its typed text. */
export async function confirmAtOnce(options: DialogOptions): Promise<boolean> {
  return (await ask({ ...options, kind: "confirm" }, true)) === true;
}

export async function promptDialog(options: PromptOptions): Promise<string | null> {
  const answer = await ask({ ...options, kind: "prompt" });
  return typeof answer === "string" ? answer : null;
}

export const confirmDiscard = () =>
  confirmDialog({ title: "Discard your changes?", confirmLabel: "Discard", danger: true });
