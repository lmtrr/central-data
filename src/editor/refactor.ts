import { isolateHistory } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, type EditorState, type Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { reportInfo } from "../status";
import { languageFor } from "../zeppelin/languages";
import { parsedTree } from "./parsedTree";

function reject(message: string) {
  reportInfo(message);
  return true;
}

const indentOf = (line: Line) => /^\s*/.exec(line.text)![0];

const PYTHON_BLOCKS = new Set(["Script", "Body"]);

function pythonStatement(state: EditorState, position: number): Line {
  let node = parsedTree(state).resolveInner(position, 1);
  while (node.parent && !PYTHON_BLOCKS.has(node.parent.name)) node = node.parent;
  return state.doc.lineAt(node.parent ? node.from : position);
}

// The Scala mode gives no statements, so the ends and the starts of the lines show where a statement continues.
const CONTINUES_LINE_ABOVE = /^\s*(?:[.)\]]|\}\s*else\b)/;
const CONTINUES_BELOW = /[([,.=&|+]\s*$/;

function scalaStatement({ doc }: EditorState, position: number): Line {
  let line = doc.lineAt(position);
  while (line.number > 1) {
    const above = doc.line(line.number - 1);
    if (!CONTINUES_LINE_ABOVE.test(line.text) && !CONTINUES_BELOW.test(above.text)) break;
    line = above;
  }
  return line;
}

const isDirective = (line: Line) => line.text.trimStart().startsWith("%");

export function refactor(view: EditorView, interpreter: string | null, wrap: boolean) {
  const language = languageFor(interpreter);
  const scala = language === "scala";
  if (!scala && language !== "python") return false;
  const { doc, selection, readOnly } = view.state;
  if (readOnly || selection.ranges.length !== 1) return false;
  const { from, to } = selection.main;
  const first = doc.lineAt(from);
  const last = doc.lineAt(Math.max(from, to - 1));
  const indent = indentOf(first);
  if (isDirective(first) || !first.text.trim()) return reject("Select code below the interpreter line.");
  const annotations = isolateHistory.of("full");
  if (wrap) {
    const lines = doc.sliceString(first.from, last.to).split("\n");
    if (lines.some(s => s.trim() && !s.startsWith(indent))) return reject("Select lines in one block.");
    const prefix = indent + (scala ? "if (" : "if ");
    const condition = scala ? "true" : "True";
    const body = lines.map(s => indent + view.state.facet(indentUnit) + s.slice(indent.length)).join("\n");
    const insert = prefix + condition + (scala ? ") {" : ":") + "\n" + body + (scala ? `\n${indent}}` : "");
    const anchor = first.from + prefix.length;
    view.dispatch({ changes: { from: first.from, to: last.to, insert }, selection: { anchor, head: anchor + condition.length }, annotations });
    return true;
  }
  const expression = doc.sliceString(from, to);
  if (to > first.to || !expression.trim() || expression !== expression.trim() || from < first.from + indent.length) {
    return reject("Select one expression on one line.");
  }
  const statement = scala ? scalaStatement(view.state, from) : pythonStatement(view.state, from);
  if (isDirective(statement)) return reject("Put the interpreter directive on its own line first.");
  const words = new Set(doc.toString().match(/\w+/g));
  let name = "value";
  for (let n = 2; words.has(name); n++) name = `value${n}`;
  const prefix = indentOf(statement) + (scala ? "val " : "");
  const assignment = `${prefix}${name} = ${expression}\n`;
  const changes = [{ from: statement.from, insert: assignment }, { from, to, insert: name }];
  const ranges = [statement.from + prefix.length, from + assignment.length].map(i => EditorSelection.range(i, i + name.length));
  view.dispatch({ changes, selection: EditorSelection.create(ranges), annotations });
  return true;
}
