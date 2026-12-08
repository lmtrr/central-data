import { createEffect, onCleanup, onMount } from "solid-js";
import { languageFor } from "../zeppelin/helpers";

const DEBOUNCE_SAVE_MS = 800;

interface Props {
  value: string;
  interpreter: string | null;
  wrap?: boolean;
  onSave: (text: string) => void | Promise<void>;
  onRun: () => void;
  flushRef?: (fn: (() => Promise<void>) | null) => void;
}

async function langFor(interpreter: string | null) {
  switch (languageFor(interpreter)) {
    case "python": {
      const { python } = await import("@codemirror/lang-python");
      return python();
    }
    case "sql": {
      const { sql } = await import("@codemirror/lang-sql");
      return sql();
    }
    case "markdown": {
      const { markdown } = await import("@codemirror/lang-markdown");
      return markdown();
    }
    case "scala": {
      const { StreamLanguage } = await import("@codemirror/language");
      const { scala } = await import("@codemirror/legacy-modes/mode/clike");
      return StreamLanguage.define(scala);
    }
    case "shell": {
      const { StreamLanguage } = await import("@codemirror/language");
      const { shell } = await import("@codemirror/legacy-modes/mode/shell");
      return StreamLanguage.define(shell);
    }
    default:
      return null;
  }
}

export default function CodeEditor(props: Props) {
  let host: HTMLDivElement | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let savedText = props.value;
  let view: import("@codemirror/view").EditorView | undefined;

  function scheduleSave(text: string) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (text === savedText) return;
      savedText = text;
      props.onSave(text);
    }, DEBOUNCE_SAVE_MS);
  }

  onMount(async () => {
    const [{ EditorView, keymap, lineNumbers }, { EditorState }, { defaultKeymap }, lang, { HighlightStyle, syntaxHighlighting }, { tags: t }] =
      await Promise.all([
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/commands"),
        langFor(props.interpreter),
        import("@codemirror/language"),
        import("@lezer/highlight"),
      ]);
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
    view = new EditorView({
      parent: host!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          ...(props.wrap ? [EditorView.lineWrapping] : []),
          EditorView.theme({
            "&": { background: "transparent", color: "var(--text)", fontSize: "var(--code-size)", lineHeight: "var(--cm-line-h)" },
            ".cm-content": { fontFamily: "var(--mono)", caretColor: "var(--text)", padding: "var(--cm-pad-top) 0" },
            ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
            ".cm-gutters": { background: "transparent", border: "none", color: "var(--faint)" },
            ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px", width: "var(--cm-gutter-w)", minWidth: "var(--cm-gutter-w)" },
            ".cm-activeLine": { backgroundColor: "rgba(79, 140, 255, 0.06)" },
            ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--muted)" },
            "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--selected) !important" },
            "&.cm-focused": { outline: "none" },
          }),
          syntaxHighlighting(highlight),
          ...(lang ? [lang] : []),
          keymap.of([
            {
              key: "Shift-Enter",
              run: () => { void flush().then(() => props.onRun()); return true; },
            },
            {
              key: "Mod-Enter",
              run: () => { void flush().then(() => props.onRun()); return true; },
            },
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) scheduleSave(u.state.doc.toString());
          }),
        ],
      }),
    });
  });

  async function flush() {
    clearTimeout(saveTimer);
    const text = view?.state.doc.toString() ?? savedText;
    if (text !== savedText) {
      savedText = text;
      await props.onSave(text);
    }
  }

  props.flushRef?.(flush);
  onCleanup(() => {
    props.flushRef?.(null);
    void flush();
    view?.destroy();
  });

  createEffect(() => {
    const v = props.value;
    const current = view;
    if (!current || v == null) return;
    const doc = current.state.doc.toString();
    if (v === doc || v === savedText) return;
    if (current.hasFocus || doc !== savedText) return;
    let pre = 0;
    while (pre < doc.length && pre < v.length && doc[pre] === v[pre]) pre++;
    let suf = 0;
    while (suf < doc.length - pre && suf < v.length - pre && doc[doc.length - 1 - suf] === v[v.length - 1 - suf]) suf++;
    savedText = v;
    current.dispatch({ changes: { from: pre, to: doc.length - suf, insert: v.slice(pre, v.length - suf) } });
  });
  return <div ref={host} class="code-editor" />;
}
