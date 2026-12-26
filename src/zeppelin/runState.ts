import type { ZeppelinParagraphJob } from "./types";

const TERMINAL = new Set(["FINISHED", "ERROR", "ABORT"]);

export function isExecuting(status: string | null | undefined): boolean {
  return status === "PENDING" || status === "RUNNING";
}

export function isTerminal(status: string | null | undefined): boolean {
  return TERMINAL.has((status ?? "").toUpperCase());
}

export type GlyphIcon = "check" | "x" | "spin" | "clock" | "play" | "stop";

export function glyphIcons(status: string | null | undefined): { state: GlyphIcon; hover: GlyphIcon | null } {
  switch (status) {
    case "RUNNING":
      return { state: "spin", hover: "stop" };
    case "PENDING":
      return { state: "clock", hover: null };
    case "FINISHED":
      return { state: "check", hover: "play" };
    case "ERROR":
      return { state: "x", hover: "play" };
    default:
      return { state: "play", hover: null };
  }
}

export interface NoteStatus {
  running: boolean;
  runningCount: number;
  total: number;
  errorIndex: number;
  progress: number | null;
}

export function noteStatus(jobs: ZeppelinParagraphJob[], isRunning: boolean): NoteStatus {
  const runningCount = jobs.filter((j) => j.status === "RUNNING" || j.status === "PENDING").length;
  const prog = jobs.find((j) => j.status === "RUNNING")?.progress;
  const progress = prog != null && /^\d+(\.\d+)?$/.test(prog.trim()) ? Math.round(Number(prog)) : null;
  return {
    running: isRunning || runningCount > 0,
    runningCount,
    total: jobs.length,
    errorIndex: jobs.findIndex((j) => j.status === "ERROR"),
    progress,
  };
}
