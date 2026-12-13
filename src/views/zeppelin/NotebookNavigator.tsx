import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { failureDetails, failureLine } from "../../zeppelin/failure";

const modes = ["Find", "Symbols", "Open notes", "Usages", "Recent", "Problems"] as const;
export type Mode = typeof modes[number];
const MAX_RESULTS = 200;
export const declarations = /^\s*(?:%[\w.]+\s+)?(?:(?:(?:async|private|final|case|lazy|override)\s+)*(?:class|object|trait|def|val|var|type)\s+|create\s+(?:or\s+replace\s+)?(?:global\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function)\s+(?:if\s+not\s+exists\s+)?|(?=[a-z_]\w*\s*=(?!=)))([\w.]+)/gim;
interface Hit { id: string; index: number; text: string; from: number; to: number; label: string; line?: number; open?: () => void }
type Source = Pick<Props, "paragraphs" | "handles" | "revision" | "connection"> & { title: string; jump: (hit: Hit) => void };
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
  connection?: string;
  mode: Mode;
  symbol?: string;
  paragraphs: ZeppelinParagraph[];
  recent: string[];
  revision: number;
  handles: Map<string, EditorHandle>;
  navigate: (hit: Hit, replacement?: string) => void;
  close: () => void;
}

function matches(props: Pick<Props, "paragraphs" | "handles" | "recent" | "connection">, mode: Mode, query: string, matchCase = false, whole = false, across = false) {
  const results: Hit[] = [];
  if (mode === "Open notes" || across) {
    for (const source of sources()) {
      if (across && source.connection !== props.connection) continue;
      source.revision;
      const hits = matches({ paragraphs: source.paragraphs, handles: source.handles, recent: [] }, across ? "Usages" : "Symbols", query);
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
  const literal = new RegExp(pattern, matchCase || mode === "Usages" ? "gu" : "giu");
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
      add(0, 0, p.title || text.trim().split("\n", 2).join(" ") || "Empty paragraph");
    } else {
      let number = 1;
      let start = 0;
      for (const m of text.matchAll(literal)) {
        const from = m.index;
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
  const [selected, setSelected] = createSignal(0);
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const hits = createMemo(() => {
    props.revision;
    return matches(props, mode(), query(), mode() === "Find" && matchCase(), mode() === "Find" && whole(), mode() === "Usages" && across());
  });
  const visible = createMemo(() => hits().slice(0, MAX_RESULTS));
  const active = () => visible()[selected()] ?? visible()[0];
  function visit(hit: Hit, replacement?: string) {
    if (!hit.open) return props.navigate(hit, replacement);
    props.close();
    hit.open();
  }
  function go(replace = false) {
    const hit = active();
    if (hit) visit(hit, replace ? replacement() : undefined);
  }
  return (
    <section class="note-nav" aria-label="Notebook navigation" onKeyDown={e => {
      e.stopPropagation();
      if (e.key === "Escape") return props.close();
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== "text" || e.isComposing) return;
      if (e.key === "Enter") { e.preventDefault(); go(e.target !== input); }
      if (!["ArrowDown", "ArrowUp"].includes(e.key) || !visible().length) return;
      e.preventDefault();
      const count = visible().length;
      setSelected((selected() + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
      e.currentTarget.querySelector(".note-hit.active")?.scrollIntoView?.({ block: "nearest" });
    }}>
      <div class="note-nav-controls">
        <div class="segmented"><For each={modes}>{m =>
          <button classList={{ active: mode() === m }} onClick={() => {
            if (m !== "Symbols" && m !== "Open notes" && m !== "Usages") setQuery("");
            setMode(m); setSelected(0); input.focus();
          }}>{m}</button>
        }</For></div>
        <input ref={input} aria-label="Search notebook" placeholder={mode() === "Find" ? "Find in all cells" : `Filter ${mode().toLowerCase()}`}
          value={query()} onInput={e => { setQuery(e.currentTarget.value); setSelected(0); }} />
        <Show when={mode() === "Usages"}>
          <label><input type="checkbox" checked={across()} onChange={e => { setAcross(e.currentTarget.checked); setSelected(0); }} />All open notes</label>
        </Show>
        <Show when={mode() === "Find" && query()}>
          <label><input type="checkbox" checked={matchCase()} onChange={e => { setMatchCase(e.currentTarget.checked); setSelected(0); }} />Match case</label>
          <label><input type="checkbox" checked={whole()} onChange={e => { setWhole(e.currentTarget.checked); setSelected(0); }} />Whole word</label>
          <input aria-label="Replacement" placeholder="Replace with" value={replacement()} onInput={e => setReplacement(e.currentTarget.value)} />
          <button disabled={!active()} onClick={() => go(true)}>Replace selected</button>
        </Show>
        <span>{hits().length > MAX_RESULTS ? `${MAX_RESULTS}+` : hits().length} results</span>
        <button onClick={props.close}>Close</button>
      </div>
      <div class="note-hits"><For each={visible()}>{hit =>
        <button class="note-hit" classList={{ active: hit === active() }} onClick={() => visit(hit)}>
          <span>Cell {hit.index + 1}</span><Show when={hit.line}><span>Line {hit.line}</span></Show>{hit.label}
        </button>
      }</For></div>
    </section>
  );
}
