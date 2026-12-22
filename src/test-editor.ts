import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";

const PARSE_TIMEOUT_MS = 5000;

/** CodeMirror stops the first parse after 20 ms. On a busy computer, a test would then read an incomplete syntax tree. */
export function parsedState(doc: string, extensions: Extension): EditorState {
  const state = EditorState.create({ doc, extensions });
  ensureSyntaxTree(state, doc.length, PARSE_TIMEOUT_MS);
  // A new state takes the complete tree.
  return state.update({}).state;
}
