import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import Search from "lucide-solid/icons/search";
import { isComposingKey } from "../composition";
import { state } from "../store";
import type { PaletteItem } from "./palette/item";
import { paletteSections } from "./palette/sections";
import { pointerMoved } from "./pointer";

export const [paletteOpen, setPaletteOpen] = createSignal(false);

const ADDRESS = /^\s*[a-z][a-z0-9+.-]*:\/\//i;

function MatchedLabel(props: { label: string; query: string }) {
  const text = () => props.query.trim();
  const start = () => (text() === "" ? -1 : props.label.toLowerCase().indexOf(text().toLowerCase()));
  const end = () => start() + text().length;
  return (
    <span class="palette-label">
      <Show when={start() >= 0} fallback={props.label}>
        {props.label.slice(0, start())}<mark>{props.label.slice(start(), end())}</mark>{props.label.slice(end())}
      </Show>
    </span>
  );
}

const LIST_ID = "palette-results";
const optionId = (index: number) => `${LIST_ID}-${index}`;

export default function CommandPalette() {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const sections = createMemo(() => {
    if (!paletteOpen()) return [];
    let next = 0;
    return paletteSections(query())
      .map(({ title, items }) => ({ title, rows: items.map((item) => ({ item, index: next++ })) }));
  });
  const results = createMemo(() => sections().flatMap(({ rows }) => rows.map(({ item }) => item)));

  let previous: Element | null = null;
  createEffect(() => {
    if (!paletteOpen()) {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
      previous = null;
      return;
    }
    previous ??= document.activeElement;
    setQuery("");
    setIndex(0);
    input?.focus();
  });

  function highlight(next: number) {
    setIndex(next);
    list?.querySelectorAll('[role="option"]')[next]?.scrollIntoView?.({ block: "nearest" });
  }

  function move(delta: 1 | -1) {
    const count = results().length;
    if (count > 0) highlight((index() + delta + count) % count);
  }

  function pick(item: PaletteItem) {
    setPaletteOpen(false);
    item.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Escape") { setPaletteOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); move(-1); return; }
    // The search field is the only part that takes the focus.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (e.key === "Enter") {
      // The focus goes back to the button that opened the list, and the same key press must not push it.
      e.preventDefault();
      const item = results()[index()];
      if (item) pick(item);
    }
  }

  return (
    <Show when={paletteOpen()}>
      <div class="palette-backdrop" onMouseDown={() => setPaletteOpen(false)}>
        <div class="palette" role="dialog" aria-modal="true" aria-label="Search" onMouseDown={(e) => e.stopPropagation()}>
          <div class="palette-input">
            <Search size={14} />
            <input
              ref={input}
              role="combobox"
              aria-label="Search"
              aria-expanded={results().length > 0}
              aria-controls={LIST_ID}
              aria-activedescendant={results().length > 0 ? optionId(index()) : undefined}
              placeholder="Search connections, commands, notes, applications, tables"
              value={query()}
              onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); if (list) list.scrollTop = 0; }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div class="palette-list" ref={list} id={LIST_ID} role="listbox" aria-label="Results" hidden={results().length === 0}>
            <For each={sections()}>
              {(section) => (
                <div role={section.title ? "group" : "presentation"} aria-label={section.title}>
                  <Show when={section.title}>
                    <div class="palette-heading" aria-hidden="true">{section.title}</div>
                  </Show>
                  <For each={section.rows}>
                    {({ item, index: row }) => (
                      <div
                        id={optionId(row)}
                        role="option"
                        aria-selected={row === index()}
                        class={`palette-item ${row === index() ? "active" : ""}`}
                        onMouseMove={(e) => { if (pointerMoved(e)) setIndex(row); }}
                        onClick={() => pick(item)}
                      >
                        <span class="palette-icon" aria-hidden="true"><Dynamic component={item.icon} /></span>
                        <MatchedLabel label={item.label} query={query()} />
                        <Show when={item.shortcut} fallback={<span class="hint">{item.hint}</span>}>
                          <span class="kbd">{item.shortcut}</span>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
          <div role="status">
            <Show when={results().length === 0}>
              <div class="palette-empty">
                No results
                <Show when={state.connections.length > 0}>
                  <p>{ADDRESS.test(query()) ? "None of your connections can open this address." : "Search finds notes, jobs, topics and tables only after you open the connection."}</p>
                </Show>
              </div>
            </Show>
          </div>
          <div class="palette-footer">
            <span><span class="kbd">↑↓</span> Select</span>
            <span><span class="kbd">↩</span> Open</span>
            <span><span class="kbd">esc</span> Close</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
