import { isolateHistory } from "@codemirror/commands";
import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType } from "@codemirror/view";
import { reportError, reportInfo } from "../status";
import { directiveLineEnd } from "../zeppelin/directive";
import type { Position, Range } from "./positions";

interface Hint {
  position: Position;
  label: string | { value: string }[];
}
interface Edit { range: Range; newText: string }

const FORMAT_OPTIONS = { tabSize: 2, insertSpaces: true };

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

async function toggleHints(view: EditorView) {
  if (view.state.field(hints).size) {
    view.dispatch({ effects: setHints.of(Decoration.none) });
    return;
  }
  const plugin = LSPPlugin.get(view);
  if (!plugin) return;
  if (!plugin.client.serverCapabilities?.inlayHintProvider) return reportInfo("This server does not offer inline hints.");
  const answer = await requestForCode<Hint>(view, plugin, "textDocument/inlayHint", directiveLineEnd(view.state.doc.toString()) ?? 0);
  const marks = answer.map(({ label, position }) => {
    const text = typeof label === "string" ? label : label.map((part) => part.value).join("");
    return Decoration.widget({ widget: new Label(text), side: 1 }).range(plugin.fromPosition(position));
  });
  if (marks.length) view.dispatch({ effects: setHints.of(Decoration.set(marks, true)) });
}

async function formatCell(view: EditorView) {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return;
  if (!plugin.client.serverCapabilities?.documentRangeFormattingProvider) return reportInfo("This server cannot format cell ranges.");
  const start = directiveLineEnd(view.state.doc.toString());
  if (start === null) return reportInfo("Put the directive on its own line first.");
  const answer = await requestForCode<Edit>(view, plugin, "textDocument/rangeFormatting", start, { options: FORMAT_OPTIONS });
  const changes = answer.map(({ range, newText }) => ({
    from: plugin.fromPosition(range.start), to: plugin.fromPosition(range.end), insert: newText,
  }));
  if (!changes.length || changes.some((edit) => edit.from < start || edit.to < edit.from)) return;
  view.dispatch({ changes, annotations: isolateHistory.of("full") });
}

/** The answer of the server for the code after the directive. It is empty when the cell changed before the answer. */
async function requestForCode<Item>(view: EditorView, plugin: LSPPlugin, method: string, start: number, extras = {}): Promise<Item[]> {
  const { doc } = view.state;
  const params = {
    textDocument: { uri: plugin.uri },
    range: { start: plugin.toPosition(start), end: plugin.toPosition(doc.length) },
    ...extras,
  };
  plugin.client.sync();
  const answer = await plugin.client.request<typeof params, Item[] | null>(method, params);
  const isCurrent = view.state.doc === doc && LSPPlugin.get(view) === plugin;
  return isCurrent ? answer ?? [] : [];
}

function command(run: (view: EditorView) => Promise<void>) {
  return (view: EditorView) => { run(view).catch(reportError); return true; };
}

export const cellTools = [hints, keymap.of([
  { key: "Mod-Alt-h", run: command(toggleHints) },
  { key: "Mod-Alt-l", run: command(formatCell) },
])];
