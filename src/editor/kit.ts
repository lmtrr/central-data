import {
  acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap,
} from "@codemirror/autocomplete";
import {
  copyLineDown, defaultKeymap, deleteLine, history, historyKeymap, indentWithTab, moveLineDown, moveLineUp, selectParentSyntax,
} from "@codemirror/commands";
import { bracketMatching, codeFolding, HighlightStyle, indentOnInput, syntaxHighlighting, toggleFold, unfoldAll } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap, selectNextOccurrence } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, keymap, lineNumbers,
  rectangularSelection, type KeyBinding,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { directiveHighlight } from "./directive";
import { cellTemplates } from "./templates";
import { refactor } from "./refactor";
import { formatSparkSql, importSparkSymbol, organizeSparkImports } from "./cellActions";
import { languageFor } from "../zeppelin/languages";
import { sparkLanguage, type InterpreterResolver } from "../zeppelin/interpreters";

export { Compartment, EditorState, Transaction } from "@codemirror/state";
export { historyField, isolateHistory } from "@codemirror/commands";
export { foldState } from "@codemirror/language";
export { forEachDiagnostic, setDiagnosticsEffect } from "@codemirror/lint";
export { EditorView, keymap } from "@codemirror/view";
export { languageExtension } from "./languages";

export function cellActions(resolve: InterpreterResolver) {
  const interpreter = (view: EditorView) => resolve(view.state.doc.toString());
  function imports(view: EditorView, action: "one" | "all" | "organize") {
    const language = sparkLanguage(interpreter(view));
    if (!language) return false;
    const scala = language === "scala";
    return action === "organize" ? organizeSparkImports(view, scala) : importSparkSymbol(view, scala, action === "all");
  }
  return [cellTemplates(resolve), keymap.of([
    { key: "Mod-Alt-v", run: view => refactor(view, interpreter(view), false) },
    { key: "Mod-Alt-t", run: view => refactor(view, interpreter(view), true) },
    { key: "Mod-Alt-l", run(view) {
      if (languageFor(interpreter(view)) !== "sql") return false;
      void formatSparkSql(view);
      return true;
    } },
    { key: "Alt-Enter", run: view => imports(view, "one") },
    { key: "Mod-Alt-i", run: view => imports(view, "all") },
    { key: "Mod-Alt-o", run: view => imports(view, "organize") },
  ])];
}

// The note view uses these keys to select the cell above or below, and to move the cell.
const NOTE_NAVIGATION_KEYS = new Set(["Alt-ArrowUp", "Alt-ArrowDown", "Mod-Alt-ArrowUp", "Mod-Alt-ArrowDown"]);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
  { tag: [t.comment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: "var(--syn-type)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syn-function)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--syn-property)" },
  { tag: [t.operator, t.punctuation, t.separator], color: "var(--syn-operator)" },
  { tag: [t.definitionKeyword, t.standard(t.variableName), t.constant(t.variableName)], color: "var(--syn-definition)" },
]);

const theme = EditorView.theme({
  "&": { background: "transparent", color: "var(--text)", fontSize: "var(--code-size)", lineHeight: "var(--cm-line-h)" },
  ".cm-content": { fontFamily: "var(--mono)", caretColor: "var(--text)", padding: "var(--cm-pad-top) 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": { background: "var(--code-bg)", border: "none", color: "var(--faint)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px", width: "var(--cm-gutter-w)", minWidth: "var(--cm-gutter-w)" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine": { backgroundColor: "var(--hover)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--selected) !important" },
  "&.cm-focused": { outline: "none" },
  ".cm-directive, .cm-directive *": { color: "var(--syn-definition) !important", fontStyle: "normal" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": { backgroundColor: "var(--accent-soft)", outline: "1px solid var(--hairline-strong)" },
  ".cm-selectionMatch": { backgroundColor: "var(--fill-hover)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warning) 28%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--warning) 55%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--raised)", color: "var(--text)", fontFamily: "var(--ui-font)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "6px 28px 6px 8px", fontSize: "12px" },
  ".cm-panel.cm-search label": {
    display: "inline-flex", alignItems: "center", gap: "4px", verticalAlign: "middle", color: "var(--muted)", fontSize: "12px",
  },
  ".cm-panel.cm-search [name=close]": { color: "var(--muted)", fontSize: "16px", top: "4px", right: "6px" },
  ".cm-textfield": {
    backgroundColor: "var(--fill)", color: "var(--text)", border: "1px solid var(--hairline-strong)",
    borderRadius: "var(--radius-xs)", fontSize: "12px", height: "var(--control-h-sm)",
  },
  ".cm-button": {
    backgroundImage: "none", backgroundColor: "var(--fill)", color: "var(--text)",
    border: "1px solid var(--hairline-strong)", borderRadius: "var(--radius-xs)", fontSize: "12px",
    height: "var(--control-h-sm)", padding: "0 8px",
  },
  ".cm-button:hover": { backgroundColor: "var(--fill-hover)" },
  ".cm-button:active": { backgroundImage: "none", backgroundColor: "var(--pressed)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-tooltip": {
    backgroundColor: "var(--raised)", color: "var(--text)", border: "1px solid var(--hairline-strong)",
    borderRadius: "var(--radius-sm)", boxShadow: "var(--shadow)", overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--mono)", fontSize: "var(--code-size)", maxHeight: "16em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--text)" },
  ".cm-completionMatchedText": { textDecoration: "none", color: "var(--accent)" },
  ".cm-completionDetail": { color: "var(--faint)", fontStyle: "normal", marginLeft: "1em" },
  ".cm-completionInfo": { padding: "6px 8px", maxWidth: "36em" },
  ".cm-tooltip.cm-tooltip-hover": { maxWidth: "48em", maxHeight: "24em", overflow: "auto" },
  ".cm-lsp-documentation": { fontFamily: "var(--ui-font)", userSelect: "text" },
  ".cm-lsp-documentation pre, .cm-lsp-documentation code": { fontFamily: "var(--mono)", fontSize: "var(--code-size)" },
  ".cm-diagnostic": { fontFamily: "var(--ui-font)", padding: "4px 8px" },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--error)" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid var(--warning)" },
  ".cm-diagnostic-info, .cm-diagnostic-hint": { borderLeft: "3px solid var(--accent)" },
});

// The library shows these texts in lowercase.
const PHRASES = {
  next: "Next", previous: "Previous", all: "All", "match case": "Match case", regexp: "Regular expression", "by word": "Whole word",
  replace: "Replace", "replace all": "Replace all", close: "Close", go: "Go",
};

// The keys of IntelliJ IDEA for line edits.
const lineEditKeymap: KeyBinding[] = [
  { key: "Mod-Shift-d", run: selectNextOccurrence, preventDefault: true },
  { key: "Mod-Shift-e", run: selectParentSyntax, preventDefault: true },
  { key: "Mod-Alt-j", run: toggleFold, preventDefault: true },
  { key: "Mod-Alt-Shift-j", run: unfoldAll, preventDefault: true },
  { key: "Mod-d", run: copyLineDown, preventDefault: true },
  { key: "Mod-Backspace", run: deleteLine },
  { key: "Shift-Alt-ArrowUp", run: moveLineUp },
  { key: "Shift-Alt-ArrowDown", run: moveLineDown },
];

export const baseExtensions: Extension = [
  lineNumbers(),
  history(),
  codeFolding(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  EditorState.phrases.of(PHRASES),
  rectangularSelection(),
  crosshairCursor(),
  indentOnInput(),
  bracketMatching(),
  closeBrackets(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  search({ top: true }),
  autocompletion({ activateOnTypingDelay: 60 }),
  theme,
  syntaxHighlighting(highlight),
  directiveHighlight,
  keymap.of([
    ...closeBracketsKeymap,
    ...lineEditKeymap,
    ...defaultKeymap.filter((b) => !NOTE_NAVIGATION_KEYS.has(b.key ?? "")),
    ...historyKeymap,
    ...searchKeymap,
    ...completionKeymap,
    { key: "Tab", run: acceptCompletion },
    indentWithTab,
  ]),
];
