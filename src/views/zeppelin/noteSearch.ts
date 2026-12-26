import { createSignal, onCleanup } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";
import type { usageFilter } from "../../editor/usageFilter";
import { failureDetails, failureLine } from "../../zeppelin/failure";
import type { ZeppelinParagraph } from "../../zeppelin/types";

export const modes = ["Find", "Symbols", "Open notes", "Usages", "Recent", "Problems"] as const;
export type Mode = typeof modes[number];
export const MAX_RESULTS = 200;
/** The number of characters that a result shows before and from the match. */
const LABEL_BEFORE = 48;
const LABEL_AFTER = 100;
export const declarations = /^\s*(?:%[\w.-]+\s+)?(?:(?:(?:async|private|final|case|lazy|override)\s+)*(?:class|object|trait|def|val|var|type)\s+|create\s+(?:or\s+replace\s+)?(?:global\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function)\s+(?:if\s+not\s+exists\s+)?|(?=[a-z_]\w*\s*=(?!=)))([\w.]+)/gim;
export interface Hit { id: string; index: number; text: string; from: number; to: number; label: string; line?: number; open?: () => void }
/** The cells to search, with the text that their editors show. */
export interface SearchedNote {
  paragraphs: ZeppelinParagraph[];
  handles: Map<string, EditorHandle>;
  revision: number;
  recent: string[];
  connection?: string;
  defaultInterpreter?: string | null;
}
type SearchedCells = Omit<SearchedNote, "revision">;
type Source = Omit<SearchedNote, "recent"> & { title: string; jump: (hit: Hit) => void };
const [sources, setSources] = createSignal<Source[]>([]);
const symbols = new WeakMap<ZeppelinParagraph, { text: string; names: Found[] }>();

function cellSymbols(cell: ZeppelinParagraph, text: string) {
  const saved = symbols.get(cell);
  if (saved?.text === text) return saved.names;
  const names = Array.from(text.matchAll(declarations), match => {
    const to = match.index + match[0].length;
    return { from: to - match[1].length, to, label: match[1] };
  });
  symbols.set(cell, { text, names });
  return names;
}

export function registerSymbols(source: Source) {
  setSources(items => [...items, source]);
  onCleanup(() => setSources(items => items.filter(item => item !== source)));
}

interface Range { from: number; to: number }
type Found = Range & { label: string; line?: number };
/** The new text of a cell after replacements, and the places of the replacements in it. */
export interface Replaced { text: string; ranges: Range[] }
type SearchOptions = { replaced?: ReadonlyMap<string, Replaced>; matchCase?: boolean; whole?: boolean; across?: boolean; filter?: Awaited<ReturnType<typeof usageFilter>> };

export function searchPattern(query: string, whole: boolean, matchCase: boolean): RegExp {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = whole ? `(?<![\\p{ID_Continue}$])${escaped}(?![\\p{ID_Continue}$])` : escaped;
  return new RegExp(pattern, matchCase ? "gu" : "giu");
}

/** The matches in the text, without the parts that a replacement made. */
function* findIn(text: string, pattern: RegExp, before: Replaced | undefined): Generator<Range> {
  const done = before?.text === text ? before.ranges : [];
  for (const m of text.matchAll(pattern)) {
    const range = { from: m.index, to: m.index + m[0].length };
    if (!done.some(r => range.from < r.to && range.to > r.from)) yield range;
  }
}

const textOf = (note: Pick<SearchedNote, "handles">, cell: ZeppelinParagraph) => note.handles.get(cell.id)?.text() ?? cell.text ?? "";

function* textHits(text: string, ranges: Iterable<Range>): Generator<Found> {
  let line = 1;
  let start = 0;
  for (const { from, to } of ranges) {
    for (; start < from; start++) if (text[start] === "\n") line++;
    const label = text.slice(Math.max(0, from - LABEL_BEFORE), from).split("\n").at(-1)! +
      text.slice(from, from + LABEL_AFTER).split("\n", 1)[0];
    yield { from, to, label: label.trim(), line };
  }
}

function problemsOf(note: SearchedCells, cell: ZeppelinParagraph, text: string): Found[] {
  const problems = (note.handles.get(cell.id)?.problems() ?? []).map(d => ({ from: d.from, to: d.to, label: d.message }));
  if (cell.status !== "ERROR") return problems;
  const line = failureLine(cell.results, text);
  const label = failureDetails(cell.results)?.cause ?? "Execution failed";
  return [{ from: line?.from ?? 0, to: line?.to ?? 0, label }, ...problems];
}

const startOf = (cell: ZeppelinParagraph, text: string): Found =>
  ({ from: 0, to: 0, label: cell.title || text.trim().split("\n", 2).join(" ") || "Empty cell" });

/** Gives the function that finds the hits of one cell. */
function finder(note: SearchedCells, mode: Mode, query: string, { replaced, matchCase, whole, filter }: SearchOptions) {
  const needle = query.toLowerCase();
  const named = (found: Found[]) => found.filter(f => f.label.toLowerCase().includes(needle));
  if (mode === "Symbols") return (cell: ZeppelinParagraph, text: string) => named(cellSymbols(cell, text));
  if (mode === "Problems") return (cell: ZeppelinParagraph, text: string) => named(problemsOf(note, cell, text));
  if (mode === "Recent") return (cell: ZeppelinParagraph, text: string) => named([startOf(cell, text)]);
  if (!query) return (cell: ZeppelinParagraph, text: string) => mode === "Find" ? [startOf(cell, text)] : [];
  const usages = mode === "Usages";
  const pattern = searchPattern(query, usages || !!whole, matchCase || (usages && filter?.kind !== "sql"));
  return (cell: ZeppelinParagraph, text: string) => {
    const ranges = findIn(text, pattern, replaced?.get(cell.id));
    return textHits(text, filter ? accepted(ranges, from => filter.accepts(cell, text, note.defaultInterpreter, from)) : ranges);
  };
}

function* accepted(ranges: Iterable<Range>, accepts: (from: number) => boolean) {
  for (const range of ranges) if (accepts(range.from)) yield range;
}

function* cellHits(note: SearchedCells, mode: Mode, query: string, options: SearchOptions): Generator<Hit> {
  const cells = note.paragraphs;
  const find = finder(note, mode, query, options);
  const indices = mode === "Recent" ? note.recent.map(id => cells.findIndex(p => p.id === id)) : cells.keys();
  for (const index of indices) {
    const cell = cells[index];
    if (!cell) continue;
    const text = textOf(note, cell);
    for (const found of find(cell, text)) yield { id: cell.id, index, text, ...found };
  }
}

function* openNoteHits(connection: string | undefined, query: string, { across, filter }: SearchOptions): Generator<Hit> {
  for (const source of sources()) {
    if (across && source.connection !== connection) continue;
    void source.revision;
    for (const hit of cellHits({ paragraphs: source.paragraphs, handles: source.handles, defaultInterpreter: source.defaultInterpreter, recent: [] }, across ? "Usages" : "Symbols", query, { filter })) {
      yield { ...hit, label: `${hit.label} in ${source.title}`, open: () => source.jump(hit) };
    }
  }
}

/** The hits, with one more than the maximum when there are more. */
export function matches(note: SearchedCells, mode: Mode, query: string, options: SearchOptions = {}): Hit[] {
  const results: Hit[] = [];
  const all = mode === "Open notes" || options.across
    ? openNoteHits(note.connection, query, options) : cellHits(note, mode, query, options);
  for (const hit of all) {
    results.push(hit);
    if (results.length > MAX_RESULTS) break;
  }
  return results;
}

/** The change of a cell that replaces all its matches, or null if it has no match. */
export function cellReplacement(note: Pick<SearchedNote, "handles">, cell: ZeppelinParagraph, index: number, pattern: RegExp,
  insert: string, before: Replaced | undefined) {
  const text = textOf(note, cell);
  const found = [...findIn(text, pattern, before)];
  if (!found.length) return null;
  const growth = insert.length - (found[0].to - found[0].from);
  const added = found.map((r, i) => ({ from: r.from + i * growth, to: r.from + i * growth + insert.length }));
  const kept = (before?.text === text ? before.ranges : []).map(r => {
    const shift = growth * found.filter(f => f.to <= r.from).length;
    return { from: r.from + shift, to: r.to + shift };
  });
  const from = found[0].from;
  const to = found.at(-1)!.to;
  const middle = found.map((r, i) => text.slice(i ? found[i - 1].to : from, r.from) + insert).join("");
  return {
    hit: { id: cell.id, index, text, from, to, label: "" }, count: found.length, middle,
    result: { text: text.slice(0, from) + middle + text.slice(to), ranges: [...kept, ...added] },
  };
}

/** The text of a cell after the replacement of one hit. */
export function replacedHit(hit: Hit, insert: string, before: Replaced | undefined): Replaced {
  const shift = insert.length - (hit.to - hit.from);
  const ranges = (before?.text === hit.text ? before.ranges : [])
    .map(r => (r.from >= hit.to ? { from: r.from + shift, to: r.to + shift } : r));
  return {
    text: hit.text.slice(0, hit.from) + insert + hit.text.slice(hit.to),
    ranges: [...ranges, { from: hit.from, to: hit.from + insert.length }],
  };
}
