import { Index, Show } from "solid-js";
import Ban from "lucide-solid/icons/ban";
import Check from "lucide-solid/icons/check";
import Clock from "lucide-solid/icons/clock";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import X from "lucide-solid/icons/x";
import { serverTime } from "../../zeppelin/serverClock";
import { executionTime, formatElapsed, formatRunTime } from "../../zeppelin/execution";
import { isTerminal } from "../../zeppelin/runState";
import { parseZeppelinDate } from "../../zeppelin/serverDate";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const MAX_PERCENT = 100;
const ICON_SIZE = 14;
const BUSY_ICON_SIZE = 10;

export function glyph(p: ZeppelinParagraph) {
  switch (p.status) {
    case "RUNNING": return "running";
    case "PENDING": return "pending";
    case "FINISHED": return "finished";
    case "ERROR": return "error";
    default: return "ready";
  }
}

export const isDisabled = (p: ZeppelinParagraph) => p.config?.enabled === false;

const END_LABELS: Record<string, string> = { ERROR: "Failed", ABORT: "Stopped" };

interface Part { text: string; class?: string; hint?: string }

function runParts(p: ZeppelinParagraph, elapsed: number | null, server?: string): Part[] {
  if (p.status === "PENDING") return [{ text: "Waiting to run" }];
  if (p.status === "RUNNING") return [{ text: elapsed === null ? "Running" : `Running ${formatElapsed(elapsed)}` }];
  if (isDisabled(p)) return [{ text: "Disabled" }];
  const duration = executionTime(p);
  const time = parseZeppelinDate(duration == null ? p.dateUpdated : p.dateFinished);
  const neverRan = !isTerminal(p.status) && !p.dateFinished;
  if (neverRan) return [];
  const shown = time ? serverTime(server, time) : undefined;
  return [
    { text: END_LABELS[p.status ?? ""] ?? "", class: p.status === "ERROR" ? "run-failed" : undefined },
    { text: duration == null ? "" : formatRunTime(duration) },
    { text: [p.user, shown?.text].filter(Boolean).join(" · "), class: "run-extra", hint: shown?.hint },
  ].filter(part => part.text);
}

export function RunInfo(props: {
  cell: ZeppelinParagraph; server?: string; interpreter: string | null; elapsed: number | null;
  locked: boolean; busy: boolean; chooseInterpreter: (button: HTMLElement) => void;
}) {
  const hint = () => props.interpreter ? `Interpreter: ${props.interpreter}. Click to change.` : "Interpreter. Click to choose.";
  return <span class="run-info">
    <button class="run-interpreter" title={hint()} aria-label={hint()} aria-haspopup="menu" aria-busy={props.busy} disabled={props.locked}
      onClick={e => { e.stopPropagation(); props.chooseInterpreter(e.currentTarget); }}>
      <span>{props.interpreter ?? "Interpreter"}</span>
      <Show when={props.busy}><LoaderCircle size={BUSY_ICON_SIZE} class="spin" /></Show>
    </button>
    <span class="run-state">
      <Index each={runParts(props.cell, props.elapsed, props.server)}>{(part, i) =>
        <span class={part().class} title={[part().text, part().hint].filter(Boolean).join("\n")}>{i > 0 ? " · " : ""}{part().text}</span>
      }</Index>
    </span>
  </span>;
}

export function StateIcon(props: { cell: ZeppelinParagraph }) {
  const state = () => glyph(props.cell);
  return <span class={`cell-state ${state()}`}>
    <Show when={state() === "finished"}><Check size={ICON_SIZE} /></Show>
    <Show when={state() === "error"}><X size={ICON_SIZE} /></Show>
    <Show when={state() === "running"}><LoaderCircle size={ICON_SIZE} class="spin" /></Show>
    <Show when={state() === "pending"}><Clock size={ICON_SIZE} /></Show>
    <Show when={props.cell.status === "ABORT"}><Ban size={ICON_SIZE} /></Show>
  </span>;
}

export function CellProgress(props: { label: string; percent: number }) {
  const known = () => props.percent > 0;
  const percent = () => Math.min(MAX_PERCENT, props.percent);
  return <div class="progress-bar cell-progress" classList={{ indeterminate: !known() }}
    role="progressbar" aria-label={props.label} aria-valuemin={0} aria-valuemax={MAX_PERCENT}
    aria-valuenow={known() ? percent() : undefined}>
    <span class="fill" style={{ width: known() ? `${percent()}%` : undefined }} />
  </div>;
}
