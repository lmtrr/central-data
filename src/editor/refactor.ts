import { isolateHistory } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { reportInfo } from "../status";
import { languageFor } from "../zeppelin/languages";

function reject(message: string) {
  reportInfo(message);
  return true;
}

export function refactor(view: EditorView, interpreter: string | null, wrap: boolean) {
  const language = languageFor(interpreter);
  const scala = language === "scala";
  if (!scala && language !== "python") return false;
  const { doc, selection, readOnly } = view.state;
  if (readOnly || selection.ranges.length !== 1) return false;
  const { from, to } = selection.main;
  const first = doc.lineAt(from);
  const last = doc.lineAt(Math.max(from, to - 1));
  const indent = first.text.match(/^\s*/)![0];
  if (first.text.trimStart().startsWith("%") || !first.text.trim()) return reject("Select code below the interpreter line.");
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
  const words = new Set(doc.toString().match(/\w+/g));
  let name = "value";
  for (let n = 2; words.has(name); n++) name = `value${n}`;
  const prefix = indent + (scala ? "val " : "");
  const assignment = `${prefix}${name} = ${expression}\n`;
  const insert = assignment + doc.sliceString(first.from, from) + name + doc.sliceString(to, first.to);
  const ranges = [first.from + prefix.length, from + assignment.length].map(i => EditorSelection.range(i, i + name.length));
  view.dispatch({ changes: { from: first.from, to: first.to, insert }, selection: EditorSelection.create(ranges), annotations });
  return true;
}
