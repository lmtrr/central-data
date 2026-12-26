import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { Compartment, EditorSelection, Extension } from "@codemirror/state";
import type { DecorationSet, EditorView } from "@codemirror/view";
import { parseInterpreter } from "../zeppelin/directive";
import type { InterpreterResolver } from "../zeppelin/interpreters";

const DEBOUNCE_SAVE_MS = 800;
// An editor is made before it scrolls into view, so the user does not see the plain text.
const LAZY_MOUNT_MARGIN = "800px 0px";
const RELEASE_DELAY_MS = 750;
const SAME_ROW_TOLERANCE_PX = 1;

type Kit = typeof import("../editor/kit");
type Direction = -1 | 1;

export interface EditorHandle {
  cursor(): number | undefined;
  text(): string;
  problems(): { from: number; to: number; message: string }[];
  select(from: number, to: number, expected: string, replacement?: string): Promise<boolean>;
  flush(): Promise<void>;
  replace(text: string): void;
  focus(at: "start" | "end"): Promise<void>;
  isActive(): boolean;
  /** Takes the focus again with the same cursor. */
  refocus(): void;
}

interface Props {
  /** The name for a screen reader. */
  label?: string;
  value: string;
  interpreter: string | null;
  /** The text of the editor can be newer than `interpreter`. */
  resolve?: InterpreterResolver;
  wrap?: boolean;
  extensions?: Extension;
  onEdit?: (text: string, originalText: string) => void;
  onDiagnostics?: () => void;
  onCopySelection?: (text: string) => void;
  onSave: (text: string) => void | Promise<void>;
  onRun: () => void;
  onFocus?: () => void;
  onEscape?: () => void;
  /** Called when the cursor moves out of the first or the last line. Returns true when another editor took the focus. */
  onLeave?: (direction: Direction) => boolean;
  handleRef?: (handle: EditorHandle | null) => void;
}

function isOnEdgeRow(view: EditorView, direction: Direction): boolean {
  const selection = view.state.selection;
  if (selection.ranges.length > 1 || !selection.main.empty) return false;
  const head = selection.main.head;
  const line = view.state.doc.lineAt(head);
  const edgeLine = direction < 0 ? 1 : view.state.doc.lines;
  if (line.number !== edgeLine) return false;
  if (!view.lineWrapping) return true;
  const here = view.coordsAtPos(head);
  const edge = view.coordsAtPos(direction < 0 ? line.from : line.to);
  return !here || !edge || Math.abs(here.top - edge.top) < SAME_ROW_TOLERANCE_PX;
}

export default function CodeEditor(props: Props) {
  let box!: HTMLDivElement;
  let host: HTMLDivElement | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let savedText = props.value;
  let view: EditorView | undefined;
  let kit: Kit | undefined;
  let creating: Promise<void> | undefined;
  let observer: IntersectionObserver | undefined;
  let nearby = true;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: { text: string; history: unknown; folds: DecorationSet; selection: EditorSelection; top: number; left: number } | undefined;
  let disposed = false;
  let replacing = false;
  let language: Compartment;
  let wrapping: Compartment;
  let extra: Compartment;
  let name: Compartment;
  let shownLanguage: Extension | undefined;
  const [ready, setReady] = createSignal(false);

  const nameOf = (label: string | undefined, loaded: Kit) =>
    loaded.EditorView.contentAttributes.of(label ? { "aria-label": label } : {});

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void flush(), DEBOUNCE_SAVE_MS);
  }

  function scheduleRelease() {
    clearTimeout(releaseTimer);
    if (nearby || !view || disposed) return;
    releaseTimer = setTimeout(() => {
      if (!view || !kit || nearby || disposed || view.hasFocus || view.composing) return;
      const { state, scrollDOM } = view;
      const text = state.doc.toString();
      if (text !== savedText) {
        scheduleRelease();
        return;
      }
      // Keep undo and selection, not the syntax tree, DOM or language server plugin.
      snapshot = {
        text, selection: state.selection, history: state.field(kit.historyField), folds: state.field(kit.foldState),
        top: scrollDOM.scrollTop, left: scrollDOM.scrollLeft,
      };
      view.destroy();
      view = undefined;
      creating = undefined;
      setReady(false);
    }, RELEASE_DELAY_MS);
  }

  async function flush() {
    clearTimeout(saveTimer);
    if (!view) return;
    const text = view.state.doc.toString();
    if (text === savedText) return;
    savedText = text;
    await props.onSave(text);
  }

  function run(): boolean {
    props.onRun();
    return true;
  }

  function leave(direction: Direction): boolean {
    if (!view || !props.onLeave || !isOnEdgeRow(view, direction)) return false;
    return props.onLeave(direction);
  }

  function escape(target: EditorView): boolean {
    if (!props.onEscape || target.state.selection.ranges.length > 1) return false;
    props.onEscape();
    return true;
  }

  function createView(): Promise<void> {
    creating ??= (async () => {
      const loaded = await import("../editor/kit");
      const languageExt = await loaded.languageExtension(props.interpreter);
      if (disposed) return;
      kit = loaded;
      language = new loaded.Compartment();
      wrapping = new loaded.Compartment();
      extra = new loaded.Compartment();
      name = new loaded.Compartment();
      shownLanguage = languageExt;
      savedText = props.value;
      const previous = snapshot?.text === savedText ? snapshot : undefined;
      snapshot = undefined;
      view = new loaded.EditorView({
        parent: host!,
        state: loaded.EditorState.create({
          doc: props.value,
          selection: previous?.selection,
          extensions: [
            previous ? [loaded.historyField.init(() => previous.history), loaded.foldState.init(() => previous.folds)] : [],
            loaded.keymap.of([
              { key: "Shift-Enter", run },
              { key: "Mod-Enter", run },
              { key: "ArrowUp", run: () => leave(-1) },
              { key: "ArrowDown", run: () => leave(1) },
            ]),
            extra.of(props.extensions ?? []),
            name.of(nameOf(props.label, loaded)),
            loaded.cellActions(text => (props.resolve ?? parseInterpreter)(text) ?? props.interpreter),
            loaded.baseExtensions,
            loaded.keymap.of([{ key: "Escape", run: escape }]),
            language.of(languageExt),
            wrapping.of(props.wrap ? loaded.EditorView.lineWrapping : []),
            loaded.EditorView.updateListener.of((u) => {
              if (u.transactions.some(t => t.effects.some(e => e.is(loaded.setDiagnosticsEffect)))) props.onDiagnostics?.();
              if (!u.docChanged || replacing) return;
              props.onEdit?.(u.state.doc.toString(), savedText);
              scheduleSave();
            }),
            loaded.EditorView.domEventHandlers({
              copy: (_, editor) => {
                const { state } = editor;
                const ranges = state.selection.ranges.filter(r => !r.empty);
                if (ranges.length) props.onCopySelection?.(ranges.map(r => state.sliceDoc(r.from, r.to)).join("\n"));
              },
              blur: (_, editor) => {
                const clean = editor.state.doc.toString() === savedText;
                void flush();
                if (clean) queueMicrotask(() => {
                  if (!disposed && view === editor) syncRemoteText();
                });
                scheduleRelease();
              },
              focus: () => { props.onFocus?.(); },
            }),
          ],
        }),
      });
      setReady(true);
      if (previous) {
        view.scrollDOM.scrollTop = previous.top;
        view.scrollDOM.scrollLeft = previous.left;
      }
      scheduleRelease();
    })();
    return creating;
  }

  onMount(() => {
    if (typeof IntersectionObserver === "undefined") {
      void createView();
      return;
    }
    observer = new IntersectionObserver((entries) => {
      nearby = entries.at(-1)?.isIntersecting ?? false;
      if (nearby) {
        clearTimeout(releaseTimer);
        void createView();
      } else scheduleRelease();
    }, { rootMargin: LAZY_MOUNT_MARGIN });
    // Not the host: it is empty until the editor exists, and WebKit can report an empty box as not visible.
    observer.observe(box);
  });

  props.handleRef?.({
    cursor: () => (view?.state.selection ?? snapshot?.selection)?.main.head,
    text: () => view?.state.doc.toString() ?? props.value,
    problems() {
      const problems: ReturnType<EditorHandle["problems"]> = [];
      if (view) kit?.forEachDiagnostic(view.state, (d, from, to) => problems.push({ from, to, message: d.message }));
      return problems;
    },
    async select(from, to, expected, replacement) {
      await createView();
      if (!view || !kit || disposed || view.state.doc.toString() !== expected) return false;
      view.focus();
      view.dispatch({
        changes: replacement === undefined ? undefined : { from, to, insert: replacement },
        annotations: replacement === undefined ? undefined : kit.isolateHistory.of("full"),
        selection: { anchor: from, head: replacement === undefined ? to : from + replacement.length },
        scrollIntoView: true,
      });
      return true;
    },
    flush,
    replace(text) {
      clearTimeout(saveTimer);
      savedText = text;
      if (!view || view.state.doc.toString() === text) return;
      replacing = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      } finally { replacing = false; }
    },
    async focus(at) {
      await createView();
      if (!view) return;
      view.focus();
      view.dispatch({ selection: { anchor: at === "start" ? 0 : view.state.doc.length }, scrollIntoView: true });
    },
    isActive: () => view !== undefined && view.contentDOM === document.activeElement,
    refocus() {
      if (!view?.dom.isConnected) return;
      view.focus();
      // The browser put the cursor at the start. The view does not see that when its element moved in the page.
      const { anchor, head } = view.state.selection.main;
      const [from, to] = [view.domAtPos(anchor), view.domAtPos(head)];
      document.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    },
  });

  onCleanup(() => {
    disposed = true;
    clearTimeout(releaseTimer);
    observer?.disconnect();
    props.handleRef?.(null);
    void flush();
    view?.destroy();
  });

  createEffect(() => {
    const wrap = props.wrap;
    if (!ready() || !view || !kit) return;
    view.dispatch({ effects: wrapping.reconfigure(wrap ? kit.EditorView.lineWrapping : []) });
  });

  createEffect(() => {
    const { label } = props;
    if (!ready() || !view || !kit) return;
    view.dispatch({ effects: name.reconfigure(nameOf(label, kit)) });
  });

  createEffect(() => {
    const extensions = props.extensions ?? [];
    if (!ready() || !view) return;
    view.dispatch({ effects: extra.reconfigure(extensions) });
  });

  createEffect(() => {
    const interpreter = props.interpreter;
    if (!ready() || !kit) return;
    void kit.languageExtension(interpreter).then((languageExt) => {
      if (disposed || !view || interpreter !== props.interpreter || languageExt === shownLanguage) return;
      shownLanguage = languageExt;
      view.dispatch({ effects: language.reconfigure(languageExt) });
    });
  });

  function syncRemoteText() {
    const v = props.value;
    const current = ready() ? view : undefined;
    if (v == null) return;
    if (!current || !kit) {
      savedText = v;
      return;
    }
    const doc = current.state.doc.toString();
    if (v === doc || v === savedText) return;
    if (current.composing || doc !== savedText) return;
    let pre = 0;
    while (pre < doc.length && pre < v.length && doc[pre] === v[pre]) pre++;
    let suf = 0;
    while (suf < doc.length - pre && suf < v.length - pre && doc[doc.length - 1 - suf] === v[v.length - 1 - suf]) suf++;
    savedText = v;
    replacing = true;
    try {
      current.dispatch({
        changes: { from: pre, to: doc.length - suf, insert: v.slice(pre, v.length - suf) },
        annotations: kit.Transaction.addToHistory.of(false),
      });
    } finally { replacing = false; }
  }
  createEffect(syncRemoteText);

  return (
    <div class="code-editor" ref={box}>
      <Show when={!ready()}><pre class="code-placeholder">{props.value}</pre></Show>
      <div ref={host} />
    </div>
  );
}
