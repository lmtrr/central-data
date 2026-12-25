import { compareNames } from "../sortOrder";
import type { ZeppelinOutputConfig, ZeppelinParagraph, ZeppelinParagraphConfig, ZeppelinParagraphJob } from "./types";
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
    list.sort((a, b) => Number(Boolean(a.note)) - Number(Boolean(b.note)) || compareNames(a.name, b.name));
    list.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return root.children;
}

/** Keeps the notes with the text in their full path, and the folders of these notes. */
export function filterNotesTree(nodes: NoteNode[], text: string): NoteNode[] {
  if (text === "") return nodes;
  const needle = text.toLowerCase();
  return nodes.flatMap((node) => {
    if (node.note) return `/${node.path}`.toLowerCase().includes(needle) ? [node] : [];
    const children = filterNotesTree(node.children, text);
    return children.length > 0 ? [{ ...node, children }] : [];
  });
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

// The sidecar writes "2026-12-23T14:03:54". Saved data can have "Dec 23, 2026, 2:03:54 PM". "Wed Dec 23 14:03:54 ICT 2026" is in the jobs of a note.
const ISO_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:Z|[+-]\d{2}:?\d{2})?$/;
const NOTE_DATE = /^(?<month>\w+)\s+(?<day>\d{1,2}),\s*(?<year>\d{4}),?\s*(?<hour>\d{1,2}):(?<minute>\d{2}):(?<second>\d{2})\s*(?<half>AM|PM)/i;
const JOB_DATE = /^\w{3} (?<month>\w{3}) (?<day>\d{1,2}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) \S+ (?<year>\d{4})$/;

/** All formats give the clock of the server. Some formats have no time zone, so this ignores the zone. */
export function parseZeppelinDate(value: string | null | undefined): number | null {
  const text = value?.trim() ?? "";
  const parts = (ISO_DATE.exec(text) ?? NOTE_DATE.exec(text) ?? JOB_DATE.exec(text))?.groups;
  if (!parts) return null;
  const month = ZEP_MONTHS[parts.month.slice(0, 3).toLowerCase()] ?? Number(parts.month) - 1;
  if (Number.isNaN(month)) return null;
  const half = parts.half?.toUpperCase();
  const hour = half ? (Number(parts.hour) % 12) + (half === "PM" ? 12 : 0) : Number(parts.hour);
  return new Date(Number(parts.year), month, Number(parts.day), hour, Number(parts.minute), Number(parts.second)).getTime();
}

// The groups are the interpreter, the options, and the end of the line if no code follows.
// A quoted option value can contain a parenthesis.
export const DIRECTIVE = /^\s*%([\w.-]+)(\((?:"(?:\\.|[^"\\\n])*"|[^")\n])*\))?[ \t]*(\n|$)?/;

const NO_OPTIONS = /^\(\s*\)$/;

/**
 * Zeppelin does not run a cell that has only an interpreter name, and it sends no event for that cell.
 * It runs a cell that has only options, for example `%r.shiny(type=run)`, and a cell with `checkEmpty: false`.
 */
export function hasCode(text: string, config?: Record<string, unknown> | null): boolean {
  if (config?.checkEmpty === false) return true;
  const options = DIRECTIVE.exec(text)?.[2];
  if (options && !NO_OPTIONS.test(options)) return true;
  return text.replace(DIRECTIVE, "").trim() !== "";
}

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

const DIRECTIVE_LINE = /^%[\w.-]+(?:\(.*\))?$/;
const TITLE_CHARS = 60;

/** The title of the cell, or the start of its code. */
export function cellTitle(cell: ZeppelinParagraph): string {
  const lines = (cell.text ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  const code = lines.find(line => !DIRECTIVE_LINE.test(line)) ?? lines[0] ?? "";
  return cell.title || code.slice(0, TITLE_CHARS) || "Empty cell";
}

export function is404(error: unknown): boolean {
  return /\bHTTP 404\b/i.test(String(error));
}

export function isCollapsed(config: { editorHide?: boolean; tableHide?: boolean } | undefined): boolean {
  return config?.editorHide === true && config?.tableHide === true;
}

export const FULL_WIDTH_COLUMNS = 12;

/** The width of a paragraph in Zeppelin columns, from 1 to 12. */
export function columnWidth(config: ZeppelinParagraphConfig | null | undefined): number {
  const columns = Math.round(Number(config?.colWidth));
  return columns >= 1 && columns <= FULL_WIDTH_COLUMNS ? columns : FULL_WIDTH_COLUMNS;
}

// Zeppelin writes this height for each output, so it does not show a choice of the user.
export const DEFAULT_OUTPUT_HEIGHT = 300;

// The Zeppelin page also writes graph.height for text and HTML, but it uses it only for tables.
const usesGraphHeight = (type: string | null | undefined) => type === "TABLE";

/** The height in pixels that the user set for an output. Undefined means an automatic height. */
export function outputHeight(
  config: ZeppelinParagraphConfig | null | undefined, index: number, type: string | null | undefined,
): number | undefined {
  const outputs = config?.results as Record<number, ZeppelinOutputConfig | null> | null | undefined;
  const output = outputs?.[index];
  const height = Number(usesGraphHeight(type) ? output?.graph?.height : output?.textHeight);
  return Number.isFinite(height) && height > 0 && height !== DEFAULT_OUTPUT_HEIGHT ? height : undefined;
}

export function withOutputHeight(
  config: ZeppelinParagraphConfig, index: number, height: number, type: string | null | undefined,
): ZeppelinParagraphConfig {
  return withOutputConfig(config, index, output => usesGraphHeight(type)
    ? { ...output, graph: { ...output?.graph, height } }
    : { ...output, textHeight: height });
}

export function withOutputConfig(
  config: ZeppelinParagraphConfig, index: number, change: (output: ZeppelinOutputConfig | undefined) => ZeppelinOutputConfig,
): ZeppelinParagraphConfig {
  const { results } = config;
  if (!Array.isArray(results)) return { ...config, results: { ...results, [index]: change(results?.[index]) } };
  const outputs = [...results];
  while (outputs.length <= index) outputs.push({});
  outputs[index] = change(outputs[index]);
  return { ...config, results: outputs };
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

export function sameRevs(now: ParagraphRevState, atStart: ParagraphRevState): boolean {
  return now.localRev === atStart.localRev && now.savedRev === atStart.savedRev;
}

export function takeServerText(now: ParagraphRevState, atStart: ParagraphRevState): boolean {
  return sameRevs(now, atStart) && now.localRev === now.savedRev;
}
