import type { ZeppelinParagraph } from "./types";

export function parseInterpreter(text: string | null | undefined): string | null {
  const first = (text ?? "").trimStart().split("\n", 1)[0].trim();
  const match = /^%([\w.-]+)/.exec(first);
  return match ? match[1].toLowerCase() : null;
}

// The groups are the interpreter, the options, and the end of the line if no code follows.
// A quoted option value can contain a parenthesis.
export const DIRECTIVE = /^\s*%([\w.-]+)(\((?:"(?:\\.|[^"\\\n])*"|[^")\n])*\))?[ \t]*(\n|$)?/;

export function codeStart(text: string): number {
  return DIRECTIVE.exec(text)?.[0].length ?? 0;
}

/** The code of a cell without the interpreter and its options. */
export function codeOf(text: string | null | undefined): string {
  return (text ?? "").slice(codeStart(text ?? "")).trim();
}

/** The place after the interpreter line. Null if code follows the interpreter on the same line. */
export function directiveLineEnd(text: string): number | null {
  const match = DIRECTIVE.exec(text);
  if (!match) return 0;
  return match[3] === undefined ? null : match[0].length;
}

const NO_OPTIONS = /^\(\s*\)$/;

/**
 * Zeppelin does not run a cell that has only an interpreter name, and it sends no event for that cell.
 * It runs a cell that has only options, for example `%r.shiny(type=run)`, and a cell with `checkEmpty: false`.
 */
export function hasCode(text: string, config?: Record<string, unknown> | null): boolean {
  if (config?.checkEmpty === false) return true;
  const options = DIRECTIVE.exec(text)?.[2];
  if (options && !NO_OPTIONS.test(options)) return true;
  return codeOf(text) !== "";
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
  const start = directiveLineEnd(text);
  if (start === null) return null;
  const directive = text.slice(0, start);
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
