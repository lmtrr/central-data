import { withoutColorCodes } from "../colorCodes";
import { DIRECTIVE } from "./directive";
import type { ZeppelinMsg, ZeppelinResults } from "./types";

const checks: Record<string, string> = {
  UNRESOLVED_COLUMN: "Check column names against the schema after the last projection.",
  AMBIGUOUS_REFERENCE: "Use a table alias to qualify the column after a join.",
  TABLE_OR_VIEW_NOT_FOUND: "Check the current catalog and database. Confirm that the view exists in this session.",
  DATATYPE_MISMATCH: "Compare the input types with the types that the expression requires.",
  DIVIDE_BY_ZERO: "Check the denominator for zero values before division.",
};

const MISSING_INTERPRETER = /^Interpreter \S+ not found$/;
const MISSING_INTERPRETER_CHECK = "Select a different interpreter above the cell, or add this one to the Zeppelin server.";

const isText = (output: ZeppelinMsg) => !output.type || output.type === "TEXT";

function errorText(results: ZeppelinResults) {
  const text = (results.msg ?? []).filter(isText).map(m => m.data ?? "").join("\n");
  return withoutColorCodes(text).replace(/\r\n/g, "\n");
}

function scalaLine(text: string, source: string) {
  const snippet = /^<console>:\d+: error:.*\n([^\n]+)\n[ \t]*\^/m.exec(text)?.[1].trim();
  if (!snippet) return;
  const lines = source.split("\n").map(line => line.trim());
  const index = lines.indexOf(snippet);
  if (index >= 0 && index === lines.lastIndexOf(snippet)) return index + 1;
}

function sqlLine(text: string, source: string) {
  const sql = /Error happens in sql: ?([\s\S]*?)\n[^\n]*?\bline (\d+)[ ,]+pos \d+/i.exec(text);
  if (!sql) return;
  const query = sql[1].trim();
  const offset = source.indexOf(query);
  if (!query || offset < 0 || offset !== source.lastIndexOf(query)) return;
  // Zeppelin can pad a later statement with newlines from earlier statements.
  const padding = sql[1].slice(0, sql[1].indexOf(query)).split("\n").length - 1;
  const relative = Number(sql[2]) - padding - 1;
  if (relative < 0 || relative >= query.split("\n").length) return;
  return source.slice(0, offset).split("\n").length + relative;
}

const IPYTHON_FRAME = /^-+> (?<number>\d+) (?<code>.+)$/gm;
const IPYTHON_SYNTAX_ERROR = /^ *(?:File "[^"\n]*ipy[^"\n]*"|Cell In ?\[\d+\]), line (?<number>\d+)\n(?<code>.+)$/gm;

// The frames go from the cell to the libraries. IPython counts from the first line of code after the directive.
function ipythonLine(text: string, source: string) {
  const code = source.replace(DIRECTIVE, "").trimStart();
  const lines = code.split("\n");
  const frame = [...text.matchAll(IPYTHON_FRAME), ...text.matchAll(IPYTHON_SYNTAX_ERROR)]
    .findLast(({ groups }) => lines[Number(groups!.number) - 1]?.trim() === groups!.code.trim());
  if (!frame) return;
  const linesBefore = source.slice(0, source.length - code.length).split("\n").length - 1;
  return linesBefore + Number(frame.groups!.number);
}

export function failureLine(results: ZeppelinResults | null | undefined, source: string) {
  if (results?.code !== "ERROR") return;
  const text = errorText(results);
  const python = /^Fail to execute line (\d+): (.+)$/m.exec(text);
  const number = python ? Number(python[1]) : sqlLine(text, source) ?? scalaLine(text, source) ?? ipythonLine(text, source);
  if (!number) return;
  const lines = source.split("\n");
  if (number < 1 || number > lines.length) return;
  if (python && lines[number - 1].trim() !== python[2].trim()) return;
  const from = lines.slice(0, number - 1).reduce((n, line) => n + line.length + 1, 0);
  return { number, from, to: from + lines[number - 1].length };
}

const EXIT_VALUE = /^ExitValue: \d+$/;

// The shell interpreter adds the exit value after the output. The last output line has the error of the command.
function shellCause(lines: string[]) {
  const exit = lines.findLastIndex((line) => EXIT_VALUE.test(line));
  return lines[exit - 1];
}

const ERROR_LINE = /^(?:(?:[\w.]+(?:Error|Exception)|\[[A-Z_][\w.]*\])[:\s]|Exception:|SystemExit(?::|$))/;
const TRACEBACK = /^(?:\S.*|.*\S)?Traceback \(most recent call last\):?$/;
const PYTHON_EXCEPTION = /^(?!(?:DEBUG|INFO|WARN(?:ING)?|ERROR|CRITICAL|FATAL)\b)[A-Za-z_][\w.]*(?::\s|:?$)/;

// A Python exception can have each name, and its message can have more than one line.
// The exception is the first line after the frames that has no indentation and starts with a name.
function pythonCause(lines: string[]) {
  const traceback = lines.findLastIndex(line => TRACEBACK.test(line));
  if (traceback < 0) return;
  const exception = lines.findIndex((line, i) => i > traceback && PYTHON_EXCEPTION.test(line));
  if (!lines.some(line => EXIT_VALUE.test(line))) return lines[exception];
  // A program in a shell cell can print a traceback, continue, and then fail with a different error.
  return lines.slice(exception + 1).findLast(line => ERROR_LINE.test(line)) ?? lines[exception];
}

// A carriage return starts the line again, so a terminal shows only the last state.
function lastState(line: string) {
  const text = line.trimEnd();
  return text.slice(text.lastIndexOf("\r") + 1);
}

const CAUSED_BY = /^Caused by:\s*(?=\S)/;

// The lines of a Python traceback need their indentation.
function causeOf(indented: string[], lines: string[]): string | undefined {
  const nested = lines.findLast((line) => CAUSED_BY.test(line));
  if (nested) return nested.replace(CAUSED_BY, "");
  const named = pythonCause(indented) ?? lines.findLast((line) => ERROR_LINE.test(line));
  return named?.replace(/:$/, "") ?? shellCause(lines) ?? lines[0];
}

function checkFor(cause: string): string | undefined {
  if (MISSING_INTERPRETER.test(cause)) return MISSING_INTERPRETER_CHECK;
  const errorClass = /\[([A-Z_]+)(?:\.[A-Z_]+)*\]/.exec(cause)?.[1];
  return errorClass && checks[errorClass];
}

/** A text can name more than one application, job or stage. The app then cannot know which one failed. */
function onlyOne(names: Iterable<string>): string | undefined {
  const [name, ...others] = new Set(names);
  return others.length === 0 ? name : undefined;
}

export function failureDetails(results: ZeppelinResults | null | undefined) {
  if (results?.code !== "ERROR") return null;
  const text = errorText(results);
  const indented = text.split("\n").map(lastState);
  const lines = indented.map(line => line.trim()).filter(Boolean);
  const cause = causeOf(indented, lines);
  if (!cause) return null;
  const stages = [...text.matchAll(/\bstage\s+(\d+)(?:\.(\d+))?\b/gi)].map(([, id, attempt = "0"]) => `${id}.${attempt}`);
  const [stage, attempt = "0"] = onlyOne(stages)?.split(".") ?? [];
  return {
    cause, stage, attempt,
    job: onlyOne([...text.matchAll(/\bjob\s+(\d+)\b/gi)].map(([, id]) => id)),
    check: checkFor(cause),
    isWholeOutput: lines.length === 1 && lines[0] === cause && !!results.msg?.every(isText),
    application: onlyOne(text.match(/\b(?:application_\d+_\d+|app-\d+-\d+)\b/g) ?? []),
  };
}

export function historyLinks(base: string, details: NonNullable<ReturnType<typeof failureDetails>>) {
  if (!details.application || !/^https?:\/\//i.test(base)) return [];
  const root = `${base.replace(/\/+$/, "")}/history/${details.application}/`;
  const links = [{ label: details.application, url: root }];
  if (details.job) links.push({ label: `Job ${details.job}`, url: `${root}jobs/job/?id=${details.job}` });
  if (details.stage) links.push({
    label: `Stage ${details.stage}.${details.attempt}`,
    url: `${root}stages/stage/?id=${details.stage}&attempt=${details.attempt}`,
  });
  return links;
}
