import { runExport, runImport } from "../connections/transferActions";
import { openLocalFile } from "../openFile";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { InfiniteData } from "@tanstack/solid-query";
import Search from "lucide-solid/icons/search";
import {
  activateTab, closeTab, openConnectionTab, openSettingsTab, reopenTab, requestAppSelection, state, toggleSidebar,
} from "../store";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { queryClient } from "../views/spark/query";
import { noteListQuery, noteTitle, openNote } from "../zeppelin/noteList";
import type { ZeppelinNoteInfo } from "../zeppelin/types";
import { requestAddConnection } from "../addConnection";
import { requestRefresh } from "../refresh";

export const [paletteOpen, setPaletteOpen] = createSignal<false | "search" | "new">(false);

interface PaletteItem {
  label: string;
  hint: string;
  run: () => void;
}

const NO_MATCH = Infinity;
const MAX_RESULTS = 50;
const ZEPPELIN_TRASH_FOLDER = "~Trash";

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

function noteItems(conn: Connection): PaletteItem[] {
  const notes = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey) ?? [];
  return notes.flatMap((note) => {
    const folders = (note.path ?? note.name).split("/").filter(Boolean).slice(0, -1);
    if (folders[0] === ZEPPELIN_TRASH_FOLDER) return [];
    const hint = ["Note", folders.join("/"), conn.name].filter(Boolean).join(" · ");
    return [{ label: noteTitle(note), hint, run: () => openNote(conn, note) }];
  });
}

interface CachedApplication {
  id: string;
  name?: string | null;
}

/** The cache has one entry for each set of filters of a list. */
function cachedData<T>(conn: Connection, method: string): T[] {
  return queryClient.getQueriesData<T>({ queryKey: [conn.id, method] }).flatMap(([, data]) => data ?? []);
}

function applicationItems(conn: Connection, kind: string, apps: CachedApplication[]): PaletteItem[] {
  const unique = new Map(apps.map((app) => [app.id, app]));
  return [...unique.values()].map((app) => ({
    label: app.name || app.id,
    hint: `${kind} · ${app.id} · ${conn.name}`,
    run: () => {
      requestAppSelection(conn.id, app.id);
      openConnectionTab(conn);
    },
  }));
}

/** Reads only the query cache. A request can cause a keychain prompt. */
function cachedItems(conn: Connection): PaletteItem[] {
  if (conn.enabled === false) return [];
  if (conn.type === "zeppelin") return noteItems(conn);
  if (conn.type === "spark-history") {
    return applicationItems(conn, "Spark application", cachedData<CachedApplication[]>(conn, "spark.applications").flat());
  }
  if (conn.type === "yarn") {
    return applicationItems(conn, "YARN application", cachedData<CachedApplication[]>(conn, "yarn.applications").flat());
  }
  if (conn.type === "spark-master") {
    const states = cachedData<{ applications: CachedApplication[] }>(conn, "sparkMaster.state");
    return applicationItems(conn, "Spark Standalone application", states.flatMap((s) => s.applications));
  }
  if (conn.type === "emr") {
    const lists = cachedData<InfiniteData<{ clusters: CachedApplication[] }>>(conn, "emr.clusters");
    return applicationItems(conn, "EMR cluster", lists.flatMap((l) => l.pages).flatMap((page) => page.clusters));
  }
  return [];
}

function items(mode: "search" | "new", query: string): PaletteItem[] {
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
  if (query.trim() !== "") list.push(...state.connections.flatMap(cachedItems));
  return list;
}

const LIST_ID = "palette-results";
const optionId = (index: number) => `${LIST_ID}-${index}`;

export default function CommandPalette() {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const filtered = createMemo(() => {
    const mode = paletteOpen();
    if (!mode) return [];
    return rankItems(items(mode, query()), query()).slice(0, MAX_RESULTS);
  });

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
    list?.children[next]?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.isComposing) return;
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
              role="combobox"
              aria-label="Search"
              aria-expanded="true"
              aria-controls={LIST_ID}
              aria-activedescendant={filtered().length > 0 ? optionId(index()) : undefined}
              placeholder={paletteOpen() === "new" ? "New…" : "Search connections, tabs, commands, notes, applications, clusters"}
              value={query()}
              onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div class="palette-list" ref={list} id={LIST_ID} role="listbox" aria-label="Results">
            <For each={filtered()}>
              {(item, i) => (
                <div
                  id={optionId(i())}
                  role="option"
                  aria-selected={i() === index()}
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
