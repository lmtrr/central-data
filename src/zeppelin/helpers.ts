import type { ZeppelinParagraph, ZeppelinParagraphJob } from "./types";
import type { ZeppelinNoteInfo } from "./types";

export interface NoteNode {
  name: string;
  path: string;
  note?: ZeppelinNoteInfo;
  children: NoteNode[];
}

export function notesTree(notes: ZeppelinNoteInfo[]): NoteNode[] {
  const root: NoteNode = { name: "", path: "", children: [] };
  for (const note of notes) {
    const path = (note.path ?? note.name).replace(/^\/+|\/+$/g, "");
    if (path === "") continue;
    const folders = path.split("/");
    const name = folders.pop()!;
    let node = root;
    for (const part of folders) {
      let child = node.children.find((c) => c.name === part && !c.note);
      if (!child) {
        child = { name: part, path: node.path ? `${node.path}/${part}` : part, children: [] };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({ name, path, note, children: [] });
  }
  const sort = (list: NoteNode[]) => {
    list.sort((a, b) => Number(Boolean(a.note)) - Number(Boolean(b.note)) || a.name.localeCompare(b.name));
    list.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return root.children;
}

export function parseInterpreter(text: string | null | undefined): string | null {
  const first = (text ?? "").trimStart().split("\n", 1)[0].trim();
  const match = /^%([\w.-]+)/.exec(first);
  return match ? match[1].toLowerCase() : null;
}

const TERMINAL = new Set(["FINISHED", "ERROR", "ABORT"]);

export function isExecuting(status: string | null | undefined): boolean {
  return status === "PENDING" || status === "RUNNING";
}

export function isTerminal(status: string | null | undefined): boolean {
  return TERMINAL.has((status ?? "").toUpperCase());
}

export interface TsvTable {
  headers: string[];
  rows: string[][];
}

export function parseTsv(data: string): TsvTable {
  const table: TsvTable = { headers: [], rows: [] };
  // Do not keep a second array of all lines while building the rows.
  let start = 0;
  while (start < data.length) {
    const newline = data.indexOf("\n", start);
    const end = newline < 0 ? data.length : newline - Number(data[newline - 1] === "\r");
    const cells = data.slice(start, end).split("\t");
    if (start === 0) table.headers = cells;
    else table.rows.push(cells);
    if (newline < 0) break;
    start = newline + 1;
  }
  return table;
}

const LANGUAGE_BY_INTERPRETER: Record<string, string> = {
  spark: "scala", "spark.spark": "scala", flink: "scala", scala: "scala",
  pyspark: "python", "spark.pyspark": "python", python: "python", ipython: "python", "flink.pyflink": "python",
  sql: "sql", "spark.sql": "sql", "flink.ssql": "sql", "flink.bsql": "sql", jdbc: "sql", hive: "sql",
  md: "markdown",
  sh: "shell",
};

export function languageFor(interpreter: string | null | undefined): string {
  const name = (interpreter ?? "").toLowerCase();
  const shortName = name.slice(name.lastIndexOf(".") + 1);
  const baseName = shortName.split("-")[0];
  return LANGUAGE_BY_INTERPRETER[name] ?? LANGUAGE_BY_INTERPRETER[shortName] ?? LANGUAGE_BY_INTERPRETER[baseName] ?? "plain";
}

const ZEP_MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export function parseZeppelinDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\w+)\s+(\d{1,2}),\s*(\d{4}),?\s*(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)/i.exec(value.trim());
  if (!m) return null;
  const month = ZEP_MONTHS[m[1].slice(0, 3).toLowerCase()];
  if (month === undefined) return null;
  let hour = Number(m[4]) % 12;
  if (m[7].toUpperCase() === "PM") hour += 12;
  const d = new Date(Number(m[3]), month, Number(m[2]), hour, Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

// The groups are the interpreter, the options, and the end of the line if no code follows.
// A quoted option value can contain a parenthesis.
const DIRECTIVE = /^\s*%([\w.-]+)(\((?:"(?:\\.|[^"\\\n])*"|[^")\n])*\))?[ \t]*(\n|$)?/;

/** Returns null if the two paragraphs use different interpreters or interpreter options. */
export function joinParagraphText(a: string, b: string, defaultInterpreter?: string | null): string | null {
  if (!b.trim()) return a.trimEnd();
  if (!a.trim()) return b.trimStart();
  const interpreter = (directive: RegExpExecArray | null) =>
    directive ? directive[1].toLowerCase() + (directive[2] ?? "") : defaultInterpreter?.toLowerCase();
  const second = DIRECTIVE.exec(b);
  const comparable = second || defaultInterpreter;
  if (comparable && interpreter(DIRECTIVE.exec(a)) !== interpreter(second)) return null;
  const code = b.slice(second?.[0].length ?? 0);
  return `${a.replace(/\n+$/, "")}\n${code.replace(/^\n+/, "")}`;
}

export function splitParagraph(text: string, cursor: number) {
  const first = text.slice(0, cursor);
  const rest = text.slice(cursor);
  const match = DIRECTIVE.exec(text);
  const directive = match?.[3] === undefined ? "" : match[0];
  if (parseInterpreter(text) && !directive) return null;
  if (!first.slice(directive.length).trim() || !rest.trim()) return null;
  return {
    first: first.replace(/\n$/, ""),
    second: (parseInterpreter(rest) ? "" : directive) + rest.replace(/^\n/, ""),
  };
}

export function isCollapsed(config: { editorHide?: boolean; tableHide?: boolean } | undefined): boolean {
  return config?.editorHide === true && config?.tableHide === true;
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

export function reconcileNote(
  local: ZeppelinParagraph[],
  server: ZeppelinParagraph[],
  dirtyIds: ReadonlySet<string>,
): ZeppelinParagraph[] {
  const byId = new Map(local.map((p) => [p.id, p]));
  return server.map((sp) => {
    const lp = byId.get(sp.id);
    if (!lp || !dirtyIds.has(sp.id)) return sp;
    return { ...sp, title: lp.title ?? sp.title, text: lp.text ?? sp.text };
  });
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

export interface ParagraphRevState {
  localRev: number;
  savedRev: number;
}

export interface FetchSnapshot {
  revAtStart: number;
}

export function takeServerText(state: ParagraphRevState, fetch: FetchSnapshot): boolean {
  return state.localRev === fetch.revAtStart && state.localRev === state.savedRev;
}
