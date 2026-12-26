import { createEffect, createMemo, createResource, createSignal, Index, on, Show } from "solid-js";
import PanelHeader from "../../components/PanelHeader";
import Segmented from "../../components/Segmented";
import { isComposingKey } from "../../composition";
import { confirmDialog } from "../../dialogs";
import { counted } from "../../format";
import { reportInfo, reportSuccess } from "../../status";
import {
  cellReplacement, matches, MAX_RESULTS, modes, replacedHit, searchPattern, type Hit, type Mode, type Replaced, type SearchedNote,
} from "./noteSearch";

interface Props extends SearchedNote {
  mode: Mode;
  /** A new number goes back to the search field. */
  findRequests?: number;
  symbol?: string;
  /** Tells if the cell still had the text of the hit. Without a record, the button to the previous location ignores the step. */
  navigate: (hit: Hit, replacement?: string, record?: boolean) => Promise<boolean>;
  close: () => void;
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
    if (props.symbol) {
      setQuery(props.symbol);
      searchAgain();
    }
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
  const remember = (id: string, result: Replaced) => setReplaced(new Map(replaced()).set(id, result));
  async function replaceActive() {
    const hit = active();
    const text = replacement();
    if (!hit || !await props.navigate(hit, text)) return;
    // The editor takes the focus and selects the new text, so the next key would overwrite it.
    replacementInput?.focus();
    remember(hit.id, replacedHit(hit, text, replaced().get(hit.id)));
    const next = visible().findIndex(h => h.index > hit.index || (h.index === hit.index && h.from >= hit.from + text.length));
    setSelected(Math.max(next, 0));
  }
  async function replaceAll() {
    const pattern = searchPattern(query(), whole(), matchCase());
    const insert = replacement();
    const changes = props.paragraphs.flatMap((p, index) => cellReplacement(props, p, index, pattern, insert, replaced().get(p.id)) ?? []);
    const matchCount = (list: typeof changes) => counted(list.reduce((sum, c) => sum + c.count, 0), "match", "matches");
    const label = `${matchCount(changes)} in ${counted(changes.length, "cell")}`;
    const confirmed = await confirmDialog({
      title: `Replace ${label}?`, message: "Each cell gets one change, and you can undo it in its editor. Collapsed cells with a match open.", confirmLabel: "Replace all",
    });
    if (!confirmed) return;
    for (const [done, change] of changes.entries()) {
      // The view tells why it did not change a cell.
      if (!await props.navigate(change.hit, change.middle, done === 0)) {
        if (done) reportInfo(`Replaced ${matchCount(changes.slice(0, done))} in ${done} of ${counted(changes.length, "cell")}, and then stopped at cell ${change.hit.index + 1}.`);
        return;
      }
      remember(change.hit.id, change.result);
    }
    setSelected(0);
    replacementInput?.focus();
    reportSuccess(`Replaced ${label}`);
  }
  function go(replace = false) {
    if (replace) return void replaceActive();
    const hit = active();
    if (hit) visit(hit);
  }
  function pickMode(next: Mode) {
    if (next !== "Symbols" && next !== "Open notes" && next !== "Usages") setQuery("");
    setMode(next);
    searchAgain();
    input.focus();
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
        <Segmented label="Search in" choices={modes} value={mode()} onPick={pickMode} />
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
          <button disabled={!active()} onClick={() => void replaceAll()}>Replace all…</button>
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
