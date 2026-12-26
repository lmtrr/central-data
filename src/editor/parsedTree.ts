import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

const PARSE_LIMIT_MS = 200;

/** The editor parses a long or slow cell in parts, and a part of the tree hides the statements after it. */
export function parsedTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, PARSE_LIMIT_MS) ?? syntaxTree(state);
}
