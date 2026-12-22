import { runExport, runImport } from "../connections/transferActions";
import { openLocalFile } from "../openFile";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import Search from "lucide-solid/icons/search";
import { activateTab, closeTab, openConnectionTab, openSettingsTab, reopenTab, state, toggleSidebar } from "../store";
import { CONNECTION_TYPE_LABELS } from "../connections/types";
import { requestAddConnection } from "../addConnection";
import { requestRefresh } from "../refresh";

export const [paletteOpen, setPaletteOpen] = createSignal<false | "search" | "new">(false);

interface PaletteItem {
  label: string;
  hint: string;
  run: () => void;
}

const NO_MATCH = Infinity;

/** A lower rank is a better match: the start of the text, the start of a word, a part of a word, then loose letters. */
function matchRank(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (q === "" || t.startsWith(q)) return 0;
  if (t.split(/[\s\-_./]+/).some((word) => word.startsWith(q))) return 1;
  if (t.includes(q)) return 2;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length ? 3 : NO_MATCH;
}

export function rankItems<T extends { label: string; hint: string }>(items: T[], query: string): T[] {
  return items
    .map((item) => ({ item, rank: Math.min(matchRank(item.label, query), matchRank(`${item.label} ${item.hint}`, query)) }))
    .filter(({ rank }) => rank !== NO_MATCH)
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

function items(mode: "search" | "new"): PaletteItem[] {
  const list: PaletteItem[] = [];
  if (mode === "new") {
    list.push({ label: "Add connection", hint: "Command", run: requestAddConnection });
    return list;
  }
  for (const conn of state.connections) {
    list.push({
      label: conn.name,
      hint: CONNECTION_TYPE_LABELS[conn.type],
      run: () => openConnectionTab(conn),
    });
  }
  for (const tab of state.tabs) {
    list.push({ label: tab.title, hint: "Open tab", run: () => activateTab(tab.key) });
  }
  list.push(
    { label: "Add connection", hint: "Command", run: requestAddConnection },
    { label: "Open file", hint: "Command", run: () => void openLocalFile() },
    { label: "Import connections", hint: "Command", run: () => void runImport() },
    { label: "Export connections", hint: "Command", run: () => void runExport() },
    { label: "Toggle sidebar", hint: "Command", run: toggleSidebar },
    {
      label: "Refresh", hint: "Command",
      run: () => { if (state.activeTab) requestRefresh(state.activeTab); },
    },
    { label: "Close tab", hint: "Command", run: () => { if (state.activeTab) closeTab(state.activeTab); } },
    { label: "Reopen closed tab", hint: "Command", run: reopenTab },
    { label: "Settings", hint: "Command", run: openSettingsTab },
  );
  return list;
}

export default function CommandPalette() {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const filtered = createMemo(() => {
    const mode = paletteOpen();
    if (!mode) return [];
    return rankItems(items(mode), query());
  });

  createEffect(() => {
    if (!paletteOpen()) return;
    setQuery("");
    setIndex(0);
    input?.focus();
  });

  function highlight(next: number) {
    setIndex(next);
    list?.children[next]?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") { setPaletteOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(Math.min(index() + 1, filtered().length - 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); highlight(Math.max(index() - 1, 0)); return; }
    if (e.key === "Enter") {
      const item = filtered()[index()];
      if (item) { setPaletteOpen(false); item.run(); }
    }
  }

  return (
    <Show when={paletteOpen()}>
      <div class="palette-backdrop" onMouseDown={() => setPaletteOpen(false)}>
        <div class="palette" onMouseDown={(e) => e.stopPropagation()}>
          <div class="palette-input">
            <Search size={14} />
            <input
              ref={input}
              placeholder={paletteOpen() === "new" ? "New…" : "Search connections, tabs, commands"}
              value={query()}
              onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div class="palette-list" ref={list}>
            <For each={filtered()}>
              {(item, i) => (
                <div
                  class={`palette-item ${i() === index() ? "active" : ""}`}
                  onMouseEnter={() => setIndex(i())}
                  onClick={() => { setPaletteOpen(false); item.run(); }}
                >
                  <span>{item.label}</span>
                  <span class="hint">{item.hint}</span>
                </div>
              )}
            </For>
            <Show when={filtered().length === 0}>
              <div class="palette-empty">No results</div>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
