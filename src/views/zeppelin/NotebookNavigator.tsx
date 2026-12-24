import { counted } from "../../format";
import { createEffect, createMemo, createResource, createSignal, For, Index, on, onCleanup, Show } from "solid-js";
import { isComposingKey } from "../../composition";
import type { usageFilter } from "../../editor/usageFilter";
import type { EditorHandle } from "../../components/CodeEditor";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import PanelHeader from "../../components/PanelHeader";
import { failureDetails, failureLine } from "../../zeppelin/failure";

const modes = ["Find", "Symbols", "Open notes", "Usages", "Recent", "Problems"] as const;
export type Mode = typeof modes[number];
const MAX_RESULTS = 200;
export const declarations = /^\s*(?:%[\w.-]+\s+)?(?:(?:(?:async|private|final|case|lazy|override)\s+)*(?:class|object|trait|def|val|var|type)\s+|create\s+(?:or\s+replace\s+)?(?:global\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function)\s+(?:if\s+not\s+exists\s+)?|(?=[a-z_]\w*\s*=(?!=)))([\w.]+)/gim;
interface Hit { id: string; index: number; text: string; from: number; to: number; label: string; line?: number; open?: () => void }
type Source = Pick<Props, "paragraphs" | "handles" | "revision" | "connection" | "defaultInterpreter"> & { title: string; jump: (hit: Hit) => void };
const [sources, setSources] = createSignal<Source[]>([]);
const symbols = new WeakMap<ZeppelinParagraph, { text: string; names: { from: number; label: string }[] }>();

function cellSymbols(cell: ZeppelinParagraph, text: string) {
  const saved = symbols.get(cell);
  if (saved?.text === text) return saved.names;
  const names = Array.from(text.matchAll(declarations), match => ({
    from: match.index + match[0].length - match[1].length, label: match[1],
  }));
  symbols.set(cell, { text, names });
  return names;
}

export function registerSymbols(source: Source) {
  setSources(items => [...items, source]);
  onCleanup(() => setSources(items => items.filter(item => item !== source)));
}

interface Props {
  defaultInterpreter?: string | null;
  connection?: string;
  mode: Mode;
  /** A new number goes back to the search field. */
  findRequests?: number;
  symbol?: string;
  paragraphs: ZeppelinParagraph[];
  recent: string[];
  revision: number;
  handles: Map<string, EditorHandle>;
  /** Tells if the cell still had the text of the hit. */
  navigate: (hit: Hit, replacement?: string) => Promise<boolean>;
  close: () => void;
}

/** The new text of a cell after replacements, and the places of the replacements in it. */
interface Replaced { text: string; ranges: { from: number; to: number }[] }
type SearchOptions = { replaced?: ReadonlyMap<string, Replaced>; matchCase?: boolean; whole?: boolean; across?: boolean; filter?: Awaited<ReturnType<typeof usageFilter>> };
function matches(props: Pick<Props, "paragraphs" | "handles" | "recent" | "connection" | "defaultInterpreter">,
  mode: Mode, query: string, { replaced, matchCase, whole, across, filter }: SearchOptions = {}) {
  const results: Hit[] = [];
  if (mode === "Open notes" || across) {
    for (const source of sources()) {
      if (across && source.connection !== props.connection) continue;
      void source.revision;
      const hits = matches({ paragraphs: source.paragraphs, handles: source.handles, recent: [], defaultInterpreter: source.defaultInterpreter },
        across ? "Usages" : "Symbols", query, { filter });
      for (const hit of hits) {
        results.push({ ...hit, label: `${hit.label} in ${source.title}`, open: () => source.jump(hit) });
        if (results.length > MAX_RESULTS) return results;
      }
    }
    return results;
  }
  const cells = props.paragraphs;
  const indices = mode === "Recent" ? props.recent.map(id => cells.findIndex(p => p.id === id)) : cells.keys();
  const needle = query.toLowerCase();
  if (mode === "Usages" && !query) return results;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = mode === "Usages" || whole ? `(?<![\\p{ID_Continue}$])${escaped}(?![\\p{ID_Continue}$])` : escaped;
  const literal = new RegExp(pattern, matchCase || (mode === "Usages" && filter?.kind !== "sql") ? "gu" : "giu");
  for (const index of indices) {
    const p = cells[index];
    if (!p) continue;
    const handle = props.handles.get(p.id);
    const text = handle?.text() ?? p.text ?? "";
    const add = (from: number, to: number, label: string) => {
      if (results.length <= MAX_RESULTS && (mode === "Find" || label.toLowerCase().includes(needle))) {
        results.push({ id: p.id, index, text, from, to, label });
      }
    };
    if (mode === "Symbols") {
      for (const { from, label } of cellSymbols(p, text)) {
        add(from, from + label.length, label);
        if (results.length > MAX_RESULTS) break;
      }
    } else if (mode === "Problems") {
      if (p.status === "ERROR") {
        const line = failureLine(p.results, text);
        add(line?.from ?? 0, line?.to ?? 0, failureDetails(p.results)?.cause ?? "Execution failed");
      }
      for (const d of handle?.problems() ?? []) add(d.from, d.to, d.message);
    } else if (mode === "Recent" || (mode === "Find" && !query)) {
      add(0, 0, p.title || text.trim().split("\n", 2).join(" ") || "Empty cell");
    } else {
      const before = replaced?.get(p.id);
      const done = before?.text === text ? before.ranges : undefined;
      let number = 1;
      let start = 0;
      for (const m of text.matchAll(literal)) {
        const from = m.index;
        if (done?.some(r => from < r.to && from + m[0].length > r.from)) continue;
        if (filter && !filter.accepts(p, text, props.defaultInterpreter, from)) continue;
        for (; start < from; start++) if (text[start] === "\n") number++;
        const line = text.slice(Math.max(0, from - 48), from).split("\n").at(-1)! +
          text.slice(from, from + 100).split("\n", 1)[0];
        results.push({ id: p.id, index, text, from, to: from + m[0].length, label: line.trim(), line: number });
        if (results.length > MAX_RESULTS) break;
      }
    }
    if (results.length > MAX_RESULTS) break;
  }
  return results;
}

export default function NotebookNavigator(props: Props) {
  const [mode, setMode] = createSignal<Mode>(props.mode);
  const [query, setQuery] = createSignal(props.symbol ?? "");
  const [replacement, setReplacement] = createSignal("");
  const [matchCase, setMatchCase] = createSignal(false);
  const [whole, setWhole] = createSignal(false);
  const [across, setAcross] = createSignal(false);
  const [kind, setKind] = createSignal("");
  const [syntax] = createResource(() => kind() || false, async name =>
    (await import("../../editor/usageFilter")).usageFilter(name));
  const [selected, setSelected] = createSignal(0);
  // The new text can contain the search text, and it must not be replaced again.
  const [replaced, setReplaced] = createSignal<ReadonlyMap<string, Replaced>>(new Map());
  let input!: HTMLInputElement;
  let replacementInput: HTMLInputElement | undefined;
  createEffect(on(() => props.findRequests, () => {
    setMode(props.mode);
    input.focus();
    input.select();
  }));
  const hits = createMemo(() => {
    void props.revision;
    const filtered = mode() === "Usages" && kind();
    if (filtered && (syntax.loading || syntax.error || syntax()?.kind !== filtered)) return [];
    return matches(props, mode(), query(), { replaced: replaced(), matchCase: mode() === "Find" && matchCase(), whole: mode() === "Find" && whole(),
      across: mode() === "Usages" && across(), filter: filtered ? syntax() : undefined });
  });
  const visible = createMemo(() => hits().slice(0, MAX_RESULTS));
  const active = () => visible()[selected()] ?? visible()[0];
  function searchAgain() {
    setReplaced(new Map());
    setSelected(0);
  }
  function visit(hit: Hit) {
    if (!hit.open) return void props.navigate(hit);
    props.close();
    hit.open();
  }
  function rememberReplaced(hit: Hit, text: string) {
    const before = replaced().get(hit.id);
    const shift = text.length - (hit.to - hit.from);
    const ranges = (before?.text === hit.text ? before.ranges : [])
      .map(r => (r.from >= hit.to ? { from: r.from + shift, to: r.to + shift } : r));
    setReplaced(new Map(replaced()).set(hit.id, {
      text: hit.text.slice(0, hit.from) + text + hit.text.slice(hit.to),
      ranges: [...ranges, { from: hit.from, to: hit.from + text.length }],
    }));
  }
  async function replaceActive() {
    const hit = active();
    const text = replacement();
    if (!hit || !await props.navigate(hit, text)) return;
    // The editor takes the focus and selects the new text, so the next key would overwrite it.
    replacementInput?.focus();
    rememberReplaced(hit, text);
    const next = visible().findIndex(h => h.index > hit.index || (h.index === hit.index && h.from >= hit.from + text.length));
    setSelected(Math.max(next, 0));
  }
  function go(replace = false) {
    if (replace) return void replaceActive();
    const hit = active();
    if (hit) visit(hit);
  }
  return (
    <section class="note-nav" aria-label="Notebook navigation" onKeyDown={e => {
      if (isComposingKey(e)) return;
      if (e.key === "Escape") return props.close();
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== "text") return;
      if (e.key === "Enter") { e.preventDefault(); go(e.target !== input); }
      if (!["ArrowDown", "ArrowUp"].includes(e.key) || !visible().length) return;
      e.preventDefault();
      const count = visible().length;
      setSelected((selected() + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
      e.currentTarget.querySelector(".note-hit.active")?.scrollIntoView?.({ block: "nearest" });
    }}>
      <PanelHeader close={props.close}>
        <div class="segmented"><For each={modes}>{m =>
          <button classList={{ active: mode() === m }} onClick={() => {
            if (m !== "Symbols" && m !== "Open notes" && m !== "Usages") setQuery("");
            setMode(m); searchAgain(); input.focus();
          }}>{m}</button>
        }</For></div>
        <span class="panel-note">{hits().length > MAX_RESULTS ? `${MAX_RESULTS}+ results` : counted(hits().length, "result")}</span>
      </PanelHeader>
      <div class="note-nav-controls">
        <input ref={input} aria-label="Search notebook" placeholder={mode() === "Find" ? "Find in all cells" : `Filter ${mode().toLowerCase()}`}
          value={query()} onInput={e => { setQuery(e.currentTarget.value); searchAgain(); }} />
        <Show when={mode() === "Usages"}>
          <select aria-label="Usage language" value={kind()} onChange={e => { setKind(e.currentTarget.value); searchAgain(); }}>
            <option value="">All text</option>
            <option value="python">Python code</option>
            <option value="scala">Scala code</option>
            <option value="sql">SQL code</option>
          </select>
          <Show when={kind() && syntax.loading}>Loading parser…</Show>
          <Show when={kind() && syntax.error}>Cannot load the parser. Select All text.</Show>
          <label><input type="checkbox" checked={across()} onChange={e => { setAcross(e.currentTarget.checked); searchAgain(); }} />All open notes</label>
        </Show>
        <Show when={mode() === "Find" && query()}>
          <label><input type="checkbox" checked={matchCase()} onChange={e => { setMatchCase(e.currentTarget.checked); searchAgain(); }} />Match case</label>
          <label><input type="checkbox" checked={whole()} onChange={e => { setWhole(e.currentTarget.checked); searchAgain(); }} />Whole word</label>
          <input ref={replacementInput} aria-label="Replacement" placeholder="Replace with" value={replacement()} onInput={e => setReplacement(e.currentTarget.value)} />
          <button disabled={!active()} onClick={() => go(true)}>Replace selected</button>
        </Show>
      </div>
      {/* A replacement changes most hits, so the rows stay and only their text changes. */}
      <div class="note-hits"><Index each={visible()}>{hit =>
        <button class="note-hit" classList={{ active: hit() === active() }} onClick={() => visit(hit())}>
          <span>Cell {hit().index + 1}</span><Show when={hit().line}><span>Line {hit().line}</span></Show>{hit().label}
        </button>
      }</Index></div>
    </section>
  );
}
