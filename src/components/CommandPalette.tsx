import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import Search from "lucide-solid/icons/search";
import { activateTab, closeTab, openSettingsTab, openTab, state, toggleSidebar } from "../store";
import { CONNECTION_TYPE_LABELS } from "../connections/types";
import { requestRefresh } from "../refresh";

export const [paletteOpen, setPaletteOpen] = createSignal<false | "search" | "new">(false);

interface PaletteItem {
  label: string;
  hint: string;
  run: () => void;
}

function fuzzy(text: string, query: string): boolean {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (q === "") return true;
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i++;
    if (i === q.length) return true;
  }
  return false;
}

function items(mode: "search" | "new"): PaletteItem[] {
  const list: PaletteItem[] = [];
  if (mode === "new") {
    list.push({ label: "Add connection", hint: "Command", run: () => window.dispatchEvent(new Event("open-connection-menu")) });
    return list;
  }
  for (const conn of state.connections) {
    list.push({
      label: conn.name,
      hint: CONNECTION_TYPE_LABELS[conn.type],
      run: () => openTab({ key: `conn:${conn.id}`, kind: "connection", title: conn.name, connectionType: conn.type }),
    });
  }
  for (const tab of state.tabs) {
    list.push({ label: tab.title, hint: "Open tab", run: () => activateTab(tab.key) });
  }
  list.push(
    { label: "Add connection", hint: "Command", run: () => window.dispatchEvent(new Event("open-connection-menu")) },
    { label: "Toggle sidebar", hint: "Command", run: toggleSidebar },
    {
      label: "Refresh", hint: "Command",
      run: () => { if (state.activeTab) requestRefresh(state.activeTab); },
    },
    { label: "Close tab", hint: "Command", run: () => { if (state.activeTab) closeTab(state.activeTab); } },
    { label: "Settings", hint: "Command", run: openSettingsTab },
  );
  return list;
}

export default function CommandPalette() {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;

  const filtered = createMemo(() => {
    const mode = paletteOpen();
    if (!mode) return [];
    return items(mode).filter((it) => fuzzy(`${it.label} ${it.hint}`, query()));
  });

  createEffect(() => {
    if (!paletteOpen()) return;
    setQuery("");
    setIndex(0);
    input?.focus();
  });

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") { setPaletteOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setIndex(Math.min(index() + 1, filtered().length - 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setIndex(Math.max(index() - 1, 0)); return; }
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
          <div class="palette-list">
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
