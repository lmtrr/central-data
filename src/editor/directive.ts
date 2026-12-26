import { RangeSetBuilder, StateField, type EditorState } from "@codemirror/state";
import { DIRECTIVE } from "../zeppelin/directive";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

const mark = Decoration.mark({ class: "cm-directive" });

function directiveRange(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    if (line.text.trim() === "") continue;
    const match = DIRECTIVE.exec(line.text);
    if (match) builder.add(line.from, line.from + match[0].trimEnd().length, mark);
    break;
  }
  return builder.finish();
}

// The directive line, for example `%spark.pyspark`, is not code of the paragraph language.
export const directiveHighlight = StateField.define<DecorationSet>({
  create: directiveRange,
  update: (value, tr) => (tr.docChanged ? directiveRange(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});
