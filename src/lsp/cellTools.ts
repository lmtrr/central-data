import { isolateHistory } from "@codemirror/commands";
import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType } from "@codemirror/view";
import { reportError, reportInfo } from "../status";
import type { Position, Range } from "./notebookProxy";

interface Hint {
  position: Position;
  label: string | { value: string }[];
}
interface Edit { range: Range; newText: string }

class Label extends WidgetType {
  constructor(readonly text: string) { super(); }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cell-hint";
    el.textContent = this.text;
    return el;
  }
}

const setHints = StateEffect.define<ReturnType<typeof Decoration.set>>();
const hints = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) return Decoration.none;
    return transaction.effects.find(e => e.is(setHints))?.value ?? value;
  },
  provide: field => EditorView.decorations.from(field),
});

async function request(view: EditorView, format: boolean) {
  if (!format && view.state.field(hints).size) {
    view.dispatch({ effects: setHints.of(Decoration.none) });
    return;
  }
  const plugin = LSPPlugin.get(view);
  if (!plugin) return;
  const { client, uri } = plugin;
  const capabilities = client.serverCapabilities;
  if (!(format ? capabilities?.documentRangeFormattingProvider : capabilities?.inlayHintProvider)) {
    return reportInfo(format ? "This server cannot format cell ranges." : "This server does not offer inline hints.");
  }
  const doc = view.state.doc;
  const prefix = /^\s*%[\w.-]+(?:\([^\n]*\))?[ \t]*\n/.exec(doc.toString())?.[0] ?? "";
  if (format && !prefix && doc.toString().trimStart().startsWith("%")) return reportInfo("Put the directive on its own line first.");
  const params = {
    textDocument: { uri },
    range: { start: plugin.toPosition(prefix.length), end: plugin.toPosition(doc.length) },
    ...(format ? { options: { tabSize: 2, insertSpaces: true } } : {}),
  };
  client.sync();
  const result = await client.request<typeof params, Hint[] | Edit[] | null>(
    format ? "textDocument/rangeFormatting" : "textDocument/inlayHint", params);
  if (view.state.doc !== doc || LSPPlugin.get(view) !== plugin || !result?.length) return;
  if (!format) {
    const marks = (result as Hint[]).map(hint => {
      const label = typeof hint.label === "string" ? hint.label : hint.label.map(part => part.value).join("");
      return Decoration.widget({ widget: new Label(label), side: 1 }).range(plugin.fromPosition(hint.position));
    });
    view.dispatch({ effects: setHints.of(Decoration.set(marks, true)) });
    return;
  }
  const changes = (result as Edit[]).map(edit => ({
    from: plugin.fromPosition(edit.range.start), to: plugin.fromPosition(edit.range.end), insert: edit.newText,
  }));
  if (changes.some(edit => edit.from < prefix.length || edit.to < edit.from)) return;
  view.dispatch({ changes, annotations: isolateHistory.of("full") });
}

export const cellTools = [hints, keymap.of([
  { key: "Mod-Alt-h", run(view) { void request(view, false).catch(reportError); return true; } },
  { key: "Mod-Alt-l", run(view) { void request(view, true).catch(reportError); return true; } },
])];
