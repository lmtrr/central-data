import { createEffect, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import FastForward from "lucide-solid/icons/fast-forward";
import Square from "lucide-solid/icons/square";
import Paintbrush from "lucide-solid/icons/paintbrush";
import Play from "lucide-solid/icons/play";
import Check from "lucide-solid/icons/check";
import X from "lucide-solid/icons/x";
import Clock from "lucide-solid/icons/clock";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import SettingsIcon from "lucide-solid/icons/settings";
import WrapText from "lucide-solid/icons/text-wrap";
import { openUrl } from "@tauri-apps/plugin-opener";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { cachedQuery, queryClient } from "../spark/query";
import type { Connection } from "../../connections/types";
import type {
  ZeppelinNote, ZeppelinNoteJobs, ZeppelinParagraph, ZeppelinParagraphConfig,
} from "../../zeppelin/types";
import { isCollapsed, isTerminal, joinParagraphText, noteStatus, parseInterpreter, parseZeppelinDate, reconcileNote, takeServerText } from "../../zeppelin/helpers";
import CodeEditor from "../../components/CodeEditor";
import PopupMenu, { type MenuItem } from "../../components/PopupMenu";
import { openContextMenu } from "../../contextmenu";
import ResultView from "./ResultView";
import ZeppelinSettingsDialog from "./ZeppelinSettingsDialog";
import { registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../../breadcrumb";
import { onRefreshRequest } from "../../refresh";
import { formatTime, formatDuration } from "../../format";
import { toastError, toastSuccess, pushToast } from "../../toast";
import { shouldNotify } from "../../notify";
import { setting, setSetting } from "../../store";
import { confirmDialog } from "../../dialogs";


interface Props {
  conn: Connection;
  noteId: string;
  tabKey: string;
  active?: boolean;
}

export default function ZeppelinView(props: Props) {
  const [note, setNote] = createSignal<ZeppelinNote | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [hidden, setHidden] = createSignal<Record<string, { code?: boolean; result?: boolean }>>({});
  const [gapIndex, setGapIndex] = createSignal<number | null>(null);
  const [moreAt, setMoreAt] = createSignal<{ x: number; y: number } | null>(null);
  const [paraMenu, setParaMenu] = createSignal<{ x: number; y: number; pid: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [wrap, setWrap] = createSignal(setting("zeppelin.wrap", false));
  let scrollEl: HTMLDivElement | undefined;
  const blockEls = new Map<string, HTMLDivElement>();
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let syncInFlight = false;
  let resyncing = false;
  let notifyStartedAt = 0;
  const [serverRunning, setServerRunning] = createSignal(false);
  const [runProgress, setRunProgress] = createSignal<number | null>(null);
  const removed404 = new Set<string>();
  const pendingSaves = new Set<string>();
  const localRevs = new Map<string, number>();
  const savedRevs = new Map<string, number>();
  const flushFns = new Map<string, () => Promise<void>>();
  const rev = (pid: string) => localRevs.get(pid) ?? 0;
  const savedRev = (pid: string) => savedRevs.get(pid) ?? 0;
  const bumpRev = (pid: string) => localRevs.set(pid, rev(pid) + 1);
  const SYNC_MS = 3000;
  const titleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const titleDrafts = new Map<string, string>();
  const TITLE_DEBOUNCE_MS = 800;

  function scheduleTitleSave(p: ZeppelinParagraph, title: string) {
    titleDrafts.set(p.id, title);
    bumpRev(p.id);
    clearTimeout(titleTimers.get(p.id));
    titleTimers.set(p.id, setTimeout(() => void saveTitle(p, title), TITLE_DEBOUNCE_MS));
  }

  function flushTitle(p: ZeppelinParagraph) {
    clearTimeout(titleTimers.get(p.id));
    titleTimers.delete(p.id);
    const title = titleDrafts.get(p.id);
    titleDrafts.delete(p.id);
    if (title === undefined || title === (p.title ?? "")) return;
    void saveTitle(p, title);
  }

  async function flushTitleNow(p: ZeppelinParagraph) {
    clearTimeout(titleTimers.get(p.id));
    titleTimers.delete(p.id);
    const title = titleDrafts.get(p.id);
    titleDrafts.delete(p.id);
    if (title === undefined || title === (p.title ?? "")) return;
    await saveTitle(p, title);
  }

  async function saveTitle(p: ZeppelinParagraph, title: string) {
    try {
      await api("zeppelin.paragraph.update", {
        noteId: props.noteId, paragraphId: p.id, title, text: p.text ?? "",
      });
      savedRevs.set(p.id, rev(p.id));
    } catch (e) {
      toastError(e);
    }
  }

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    return callSidecar<T>(method, {
      url: props.conn.url,
      ...connExtras(props.conn),
      ...extra,
    }, props.conn.id);
  }

  const noteKey = () => [props.conn.id, "zeppelin.note.get", { noteId: props.noteId }];
  function applyFetchedNote(local: ZeppelinParagraph[], server: ZeppelinParagraph[], snap: Map<string, number>): ZeppelinParagraph[] {
    const keep = new Set(
      local.filter((p) => !takeServerText(
        { localRev: rev(p.id), savedRev: savedRev(p.id) },
        { revAtStart: snap.get(p.id) ?? 0 },
      )).map((p) => p.id),
    );
    return reconcileNote(local, server, keep);
  }

  const noteQuery = cachedQuery<{ d: ZeppelinNote; snap: Map<string, number> }>(
    noteKey,
    async () => {
      const snap = new Map(localRevs);
      const d = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
      return { d, snap };
    },
    0,
  );

  createEffect(() => {
    const res = noteQuery.data();
    if (res) {
      const d = res.d;
      const n = untrack(note);
      setNote(n ? { ...d, paragraphs: applyFetchedNote(n.paragraphs, d.paragraphs, res.snap) } : d);
      setError(null);
      if (selected() === null && d.paragraphs.length > 0) setSelected(d.paragraphs[0].id);
    }
  });
  createEffect(() => {
    if (noteQuery.error()) setError(noteQuery.error());
  });

  function load() {
    void queryClient.invalidateQueries({ queryKey: noteKey() });
  }

  onMount(load);

  const pathParts = () => (note()?.path ?? note()?.name ?? "").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const offRefresh = onRefreshRequest(props.tabKey, () => void load());
  onMount(() => { syncTimer = setInterval(() => void syncTick(), SYNC_MS); });
  onCleanup(() => {
    offRefresh();
    clearInterval(syncTimer);
    unregisterHeaderChrome(props.tabKey);
  });

  const paragraphs = () => note()?.paragraphs ?? [];
  const selectedIndex = () => paragraphs().findIndex((p) => p.id === selected());
  const firstErrorIndex = () => paragraphs().findIndex((p) => p.status === "ERROR");
  const runningCount = () => paragraphs().filter((p) => p.status === "RUNNING" || p.status === "PENDING").length;

  function dirtyIds(): Set<string> {
    const ids = new Set([...titleDrafts.keys(), ...pendingSaves]);
    for (const p of paragraphs()) {
      if (rev(p.id) !== savedRev(p.id)) ids.add(p.id);
    }
    return ids;
  }

  function is404(e: unknown): boolean {
    return String(e).includes("404");
  }

  function dropRemoved(pid: string) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter((x) => x.id !== pid) });
    if (!removed404.has(pid)) {
      removed404.add(pid);
      pushToast("info", "Paragraph was removed on the server");
    }
    void resyncNote();
  }

  function handleParagraphError(pid: string, e: unknown): boolean {
    if (is404(e)) {
      dropRemoved(pid);
      return true;
    }
    return false;
  }

  async function resyncNote() {
    if (resyncing) return;
    resyncing = true;
    try {
      const snap = new Map(localRevs);
      const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
      const n = note();
      if (!n) return;
      setNote({ ...fresh, paragraphs: applyFetchedNote(n.paragraphs, fresh.paragraphs, snap) });
    } catch { /* transient; the next sync tick retries */ }
    finally { resyncing = false; }
  }

  async function fetchResult(pid: string) {
    const revAtStart = rev(pid);
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
      if (takeServerText({ localRev: rev(pid), savedRev: savedRev(pid) }, { revAtStart })) {
        patchParagraph(p);
      } else {
        const local = paragraphs().find((x) => x.id === pid);
        patchParagraph({ ...p, title: local?.title, text: local?.text });
      }
    } catch (e) {
      handleParagraphError(pid, e);
    }
  }

  function applyJobs(jobs: ZeppelinNoteJobs) {
    setServerRunning(jobs.isRunning);
    const n = note();
    if (!n) return;
    const status = noteStatus(jobs.paragraphs, jobs.isRunning);
    setRunProgress(status.progress);
    const localIds = n.paragraphs.map((p) => p.id);
    const serverIds = jobs.paragraphs.map((j) => j.id);
    const same = serverIds.length === localIds.length && serverIds.every((id, i) => id === localIds[i]);
    const byId = new Map(jobs.paragraphs.map((j) => [j.id, j]));
    const before = new Map(n.paragraphs.map((p) => [p.id, p.status]));
    setNote({
      ...n,
      paragraphs: n.paragraphs.map((p) => {
        const j = byId.get(p.id);
        if (!j || j.status == null) return p;
        return { ...p, status: j.status };
      }),
    });
    if (!same) {
      void resyncNote();
      return;
    }
    for (const j of jobs.paragraphs) {
      const was = before.get(j.id);
      if (j.id && isTerminal(j.status) && !isTerminal(was ?? undefined)) void fetchResult(j.id);
    }
    if (notifyStartedAt > 0 && !jobs.isRunning && !status.running) {
      const ms = Date.now() - notifyStartedAt;
      notifyStartedAt = 0;
      void notifyRun(note()?.name ?? "note", "FINISHED", ms);
    }
  }

  async function syncTick() {
    if (syncInFlight) return;
    // A run that can end with a notification is polled also when the user looks at something else.
    const awaitsNotification = notifyStartedAt > 0 && props.conn.zeppelinNotify !== false;
    if (!awaitsNotification) {
      if (props.active === false) return;
      try {
        if (!(await getCurrentWindow().isFocused())) return;
      } catch { /* browser: treat as focused */ }
    }
    syncInFlight = true;
    try {
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId: props.noteId });
      applyJobs(jobs);
    } catch { /* next tick retries */ }
    finally { syncInFlight = false; }
  }

  function scrollToParagraph(pid: string) {
    const el = blockEls.get(pid);
    const scroller = scrollEl;
    if (!el || !scroller) return;
    const top = el.offsetTop - scroller.clientHeight / 3;
    scroller.scrollTop = Math.max(0, top);
  }

  function selectParagraph(pid: string) {
    setSelected(pid);
    scrollToParagraph(pid);
  }

  function runStatus(): { text: string; running?: boolean; linkPid?: string } | null {
    if (serverRunning() || runningCount() > 0) {
      const prog = runProgress();
      const pct = prog != null ? ` · ${prog}%` : "";
      return { running: true, text: `Running ${Math.max(runningCount(), 1)}/${paragraphs().length}${pct}` };
    }
    const i = firstErrorIndex();
    if (i >= 0) return { text: "Error in", linkPid: paragraphs()[i].id };
    return null;
  }

  function registerViewChrome(): null {
    registerHeaderActions(props.tabKey, (
      <>
        <button class="icon-btn run-all" title="Run all" onClick={() => void runAll()}><FastForward /></button>
        <button class="icon-btn" title="Stop all" onClick={() => void stopAll()}><Square /></button>
        <button class="icon-btn" title="Clear all outputs" onClick={() => void clearOutputs()}><Paintbrush /></button>
        <Show when={runStatus()}>
          {(s) => (
            <span class={`note-status ${s().running ? "running" : ""}`}>
              <Show when={s().running}><LoaderCircle size={12} class="spin" /></Show>
              <span class="note-status-text">{s().text + " "}</span>
              <Show when={s().linkPid}>
                {(pid) => (
                  <a href="#" class="note-status-link" onClick={(e) => { e.preventDefault(); selectParagraph(pid()); }}>
                    paragraph {paragraphs().findIndex((x) => x.id === pid()) + 1}
                  </a>
                )}
              </Show>
            </span>
          )}
        </Show>
        <button
          class="icon-btn"
          title="More"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMoreAt({ x: r.left, y: r.bottom + 2 });
          }}
        ><Ellipsis /></button>
        <button class="icon-btn" title="Dependencies and Interpreter Settings"
          onClick={() => setSettingsOpen(true)}><SettingsIcon /></button>
        <button
          class={`icon-btn ${wrap() ? "active" : ""}`}
          title="Soft wrap"
          onClick={() => { const v = !wrap(); setWrap(v); setSetting("zeppelin.wrap", v); }}
        ><WrapText /></button>
      </>
    ));
    registerBreadcrumb(props.tabKey, pathParts());
    return null;
  }

  function patchParagraph(p: Partial<ZeppelinParagraph> & { id: string }) {
    const n = note();
    if (!n) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((x) => (x.id === p.id ? { ...x, ...p } : x)) });
  }

  async function notifyRun(title: string, status: string, durationMs: number) {
    const settings = {
      enabled: props.conn.zeppelinNotify !== false,
      thresholdSec: props.conn.zeppelinNotifySec ?? 60,
    };
    let focused = true;
    try {
      focused = await getCurrentWindow().isFocused();
    } catch { /* not in tauri */ }
    if (!shouldNotify(durationMs, settings, focused, props.active !== false)) return;
    try {
      await sendNotification({
        title: `Paragraph finished: ${title}`,
        body: `${status} in ${formatDuration(durationMs)}`,
      });
    } catch { /* notifications unavailable */ }
  }

  function paragraphTitle(p: ZeppelinParagraph): string {
    return p.title || (p.text ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 60) || "paragraph";
  }

  async function runParagraph(pid: string) {
    const p = paragraphs().find((x) => x.id === pid);
    if (!p) return;
    await flushTitleNow(p);
    await flushFns.get(pid)?.();
    patchParagraph({ id: pid, status: "PENDING", results: null });
    const started = Date.now();
    try {
      await api("zeppelin.paragraph.run", { noteId: props.noteId, paragraphId: pid });
      notifyStartedAt = started;
      void syncTick();
    } catch (e) {
      if (handleParagraphError(pid, e)) return;
      patchParagraph({ id: pid, status: "ERROR", results: { code: "ERROR", msg: [{ type: "TEXT", data: String(e) }] } });
      void notifyRun(paragraphTitle(p), "ERROR", Date.now() - started);
    }
  }

  function toggleRun(p: ZeppelinParagraph) {
    if (isTerminal(p.status) || p.status == null) void runParagraph(p.id);
    else void cancelParagraph(p.id);
  }

  async function cancelParagraph(pid: string) {
    try {
      await api("zeppelin.paragraph.cancel", { noteId: props.noteId, paragraphId: pid });
      void load();
    } catch (e) {
      if (handleParagraphError(pid, e)) return;
      toastError(e);
    }
  }

  async function addParagraph(index?: number) {
    try {
      await api("zeppelin.paragraph.add", { noteId: props.noteId, text: "", ...(index !== undefined ? { index } : {}) });
      void load();
    } catch (e) {
      toastError(e);
    }
  }

  async function updateParagraph(p: ZeppelinParagraph, text: string) {
    pendingSaves.add(p.id);
    bumpRev(p.id);
    patchParagraph({ id: p.id, text });
    try {
      await api("zeppelin.paragraph.update", {
        noteId: props.noteId, paragraphId: p.id, title: p.title ?? "", text,
      });
      savedRevs.set(p.id, rev(p.id));
    } catch (e) {
      if (handleParagraphError(p.id, e)) return;
      toastError(e);
    } finally {
      pendingSaves.delete(p.id);
    }
  }

  async function moveParagraph(pid: string, delta: number) {
    const n = note();
    if (!n) return;
    const index = n.paragraphs.findIndex((p) => p.id === pid);
    const target = index + delta;
    if (target < 0 || target >= n.paragraphs.length) return;
    try {
      await api("zeppelin.paragraph.move", { noteId: props.noteId, paragraphId: pid, index: target });
      void load();
    } catch (e) {
      toastError(e);
    }
  }

  async function joinWithNext(pid: string) {
    const ps = paragraphs();
    const i = ps.findIndex((p) => p.id === pid);
    if (i < 0 || i + 1 >= ps.length) return;
    const a = ps[i];
    const b = ps[i + 1];
    const hasResults = (b.results?.msg?.length ?? 0) > 0;
    if (hasResults && !(await confirmDialog({
      title: "Join paragraphs?",
      message: "The next paragraph has results. The join deletes that paragraph and its results.",
      confirmLabel: "Join",
    }))) return;
    try {
      await api("zeppelin.paragraph.update", {
        noteId: props.noteId, paragraphId: a.id,
        title: a.title ?? "", text: joinParagraphText(a.text ?? "", b.text ?? ""),
      });
      await api("zeppelin.paragraph.delete", { noteId: props.noteId, paragraphId: b.id });
      void load();
    } catch (e) {
      toastError(e);
    }
  }

  async function setCollapsed(p: ZeppelinParagraph, collapsed: boolean) {
    const config: ZeppelinParagraphConfig = { ...(p.config ?? {}), editorHide: collapsed, tableHide: collapsed };
    patchParagraph({ id: p.id, config });
    try {
      await api("zeppelin.paragraph.config", {
        noteId: props.noteId, paragraphId: p.id, config,
      });
    } catch (e) {
      toastError(e);
    }
  }

  async function clearOutputs() {
    const n = note();
    if (!n) return;
    const confirmed = await confirmDialog({
      title: "Clear all outputs?",
      message: "The results of all paragraphs in this note are removed.",
      confirmLabel: "Clear",
    });
    if (!confirmed) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((p) => ({ ...p, results: null })) });
    try {
      await api("zeppelin.note.clear", { noteId: props.noteId });
    } catch (e) {
      setNote(n);
      toastError(e);
    }
  }

  function toggleAllHidden(key: "code" | "result", hide: boolean) {
    const next: Record<string, { code?: boolean; result?: boolean }> = {};
    for (const p of paragraphs()) next[p.id] = { ...hidden()[p.id], [key]: hide };
    setHidden(next);
  }

  function collapseAll(collapsed: boolean) {
    for (const p of paragraphs()) void setCollapsed(p, collapsed);
  }

  async function runAll() {
    try {
      const started = Date.now();
      await api("zeppelin.note.runAll", { noteId: props.noteId });
      notifyStartedAt = started;
      void syncTick();
    } catch (e) {
      toastError(e);
    }
  }

  function toggleHiddenOne(pid: string, key: "code" | "result") {
    const h = hidden()[pid] ?? {};
    setHidden({ ...hidden(), [pid]: { ...h, [key]: !h[key] } });
  }

  function paragraphItems(p: ZeppelinParagraph): MenuItem[] {
    return [
      { label: "Move up", onClick: () => void moveParagraph(p.id, -1) },
      { label: "Move down", onClick: () => void moveParagraph(p.id, 1) },
      { label: hidden()[p.id]?.code ? "Show code" : "Hide code",
        onClick: () => toggleHiddenOne(p.id, "code") },
      { label: hidden()[p.id]?.result ? "Show result" : "Hide result",
        onClick: () => toggleHiddenOne(p.id, "result") },
      { label: "", separator: true },
      { label: "Delete", onClick: () => void deleteParagraph(p.id) },
    ];
  }

  async function deleteParagraph(pid: string) {
    const confirmed = await confirmDialog({ title: "Delete this paragraph?", confirmLabel: "Delete", danger: true });
    if (!confirmed) return;
    try {
      await api("zeppelin.paragraph.delete", { noteId: props.noteId, paragraphId: pid });
      void load();
    } catch (e) {
      toastError(e);
    }
  }

  async function stopAll() {
    try {
      await api("zeppelin.note.stopAll", { noteId: props.noteId });
      void syncTick();
      void load();
    } catch (e) {
      toastError(e);
    }
  }

  function moreMenu(): MenuItem[] {
    const allCode = paragraphs().every((p) => hidden()[p.id]?.code);
    const allResult = paragraphs().every((p) => hidden()[p.id]?.result);
    const allCollapsed = paragraphs().every((p) => isCollapsed(p.config ?? undefined));
    return [
      { label: allCode ? "Show all code" : "Hide all code", onClick: () => toggleAllHidden("code", !allCode) },
      { label: allResult ? "Show all output" : "Hide all output", onClick: () => toggleAllHidden("result", !allResult) },
      { label: allCollapsed ? "Expand all" : "Collapse all", onClick: () => collapseAll(!allCollapsed) },
      { label: "Open in browser", onClick: () => void openUrl(`${props.conn.url}/#/notebook/${props.noteId}`) },
    ];
  }

  function moveSelection(delta: number) {
    const ps = paragraphs();
    if (ps.length === 0) return;
    const i = selectedIndex();
    const next = Math.min(ps.length - 1, Math.max(0, (i === -1 ? 0 : i) + delta));
    selectParagraph(ps[next].id);
  }

  function onKeyDown(e: KeyboardEvent) {
    const pid = selected();
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      if (pid) void runParagraph(pid);
      return;
    }
    if (e.code === "KeyB" && e.ctrlKey && e.altKey) {
      e.preventDefault();
      const i = selectedIndex();
      void addParagraph(i === -1 ? undefined : i + 1);
      return;
    }
    if (e.key === "M" && e.shiftKey && e.metaKey) {
      e.preventDefault();
      if (pid) void joinWithNext(pid);
      return;
    }
    if (e.altKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      moveSelection(e.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (e.altKey && e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      if (pid) void moveParagraph(pid, e.key === "ArrowDown" ? 1 : -1);
    }
  }

  function glyph(p: ZeppelinParagraph) {
    const s = p.status ?? "READY";
    if (s === "RUNNING" || s === "PENDING") return s === "RUNNING" ? "running" : "pending";
    if (s === "FINISHED") return "finished";
    if (s === "ERROR") return "error";
    return "ready";
  }

  function footerText(p: ZeppelinParagraph): string {
    const ms = parseZeppelinDate(p.dateUpdated);
    const when = ms ? formatTime(ms) : "";
    return p.user || when ? `Last updated by ${p.user ?? "unknown"}${when ? ` at ${when}` : ""}` : "";
  }

  function rulerMarks() {
    const ps = paragraphs();
    return ps.map((p, i) => ({
      pid: p.id,
      top: ((i + 0.5) / ps.length) * 100,
      cls: p.status === "ERROR" ? "error" : (p.status === "RUNNING" || p.status === "PENDING" ? "running" : ""),
    })).filter((m) => m.cls !== "");
  }

  const gapVisible = (i: number) => gapIndex() === i || (selectedIndex() + 1 === i);

  return (
    <div class="zeppelin-view" onKeyDown={onKeyDown}>
      <Show when={serverRunning() || runningCount() > 0}>
        <div class="run-bar"><div class="run-seg" /></div>
      </Show>
      {registerViewChrome()}
      <Show when={error()}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={() => void load()}>Retry</button></div>
      </Show>
      <Show when={note()} fallback={<Show when={!error()}><div class="nothing">Loading note…</div></Show>}>
        {(n) => (
          <div class="pg-scroll" ref={scrollEl}>
            <div class="pblocks">
              <For each={n().paragraphs.map((x) => x.id)}>
                {(pid, i) => {
                  let last: ZeppelinParagraph | undefined;
                  const p = () => {
                    const cur = n()!.paragraphs.find((x) => x.id === pid);
                    if (cur) last = cur;
                    return last!;
                  };
                  return (
                  <>
                    <div class={`pg-gap ${gapVisible(i()) ? "visible" : ""}`}
                      onMouseEnter={() => setGapIndex(i())}
                      onMouseLeave={() => setGapIndex(null)}
                    >
                      <Show when={gapVisible(i())}>
                        <div class="pg-pill">
                          <button onClick={() => void addParagraph(i())}>+ Insert Paragraph ⌃⌥B</button>
                          <Show when={i() > 0}>
                            <button
                              onClick={() => void joinWithNext(n().paragraphs[i() - 1].id)}
                            >Join Paragraphs ⇧⌘M</button>
                          </Show>
                        </div>
                      </Show>
                    </div>
                    <Show
                      when={!isCollapsed(p().config ?? undefined)}
                      fallback={
                        <div class="pcollapsed-row">
                          <div class="gcell">
                            <button
                              class="pg-chevron"
                              title="Expand"
                              onClick={() => { setSelected(p().id); void setCollapsed(p(), false); }}
                            ><ChevronRight size={12} /></button>
                          </div>
                          <div
                            class="pg-collapsed"
                            onClick={() => { setSelected(p().id); void setCollapsed(p(), false); }}
                          >Collapsed paragraph {i() + 1}</div>
                        </div>
                      }
                    >
                      <div
                        class={`pblock ${selected() === p().id ? "selected" : ""} ${glyph(p()) === "running" || glyph(p()) === "pending" ? "running" : ""}`}
                        ref={(el) => blockEls.set(p().id, el)}
                        onClick={() => setSelected(p().id)}
                        onContextMenu={(e) => {
                          const el = e.target as HTMLElement;
                          if (el.closest(".cm-editor") || window.getSelection()?.toString()) return;
                          setSelected(p().id);
                          openContextMenu(e, paragraphItems(p()));
                        }}
                      >
                        <div class="pbody">
                          <div class="ptitle-row">
                            <div class="gcell">
                              <button
                                class="pg-chevron"
                                title="Collapse"
                                onClick={(e) => { e.stopPropagation(); void setCollapsed(p(), true); }}
                              ><ChevronDown size={12} /></button>
                            </div>
                            <input
                              class="para-title"
                              value={p().title ?? ""}
                              placeholder="Add title"
                              onInput={(e) => scheduleTitleSave(p(), e.currentTarget.value)}
                              onBlur={() => flushTitle(p())}
                              onClick={(e) => e.stopPropagation()}
                            />
                            <div class="para-head-row">
                              <button
                                class="icon-btn para-menu-btn"
                                title="Paragraph actions"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                  setParaMenu({ x: r.left, y: r.bottom + 2, pid: p().id });
                                }}
                              ><Ellipsis size={13} /></button>
                            </div>
                          </div>
                          <div class="pcode-row">
                            <div class={`pgutter ${glyph(p())}`}>
                              <div class="pg-line1">
                              <button
                                class="pg-glyph"
                                title={isTerminal(p().status) || p().status == null ? "Run paragraph" : "Cancel"}
                                onClick={(e) => { e.stopPropagation(); toggleRun(p()); }}
                              >
                                <Show when={glyph(p()) === "finished"}><Check size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "error"}><X size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "running"}><LoaderCircle size={14} class="spin i-state" /><Square size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "pending"}><Clock size={14} /></Show>
                                <Show when={glyph(p()) === "ready"}><Play size={14} /></Show>
                              </button>
                              </div>
                            </div>
                            <div class="pcode">
                              <Show when={!hidden()[p().id]?.code}>
                                <CodeEditor
                                  value={p().text ?? ""}
                                  interpreter={parseInterpreter(p().text)}
                                  wrap={wrap()}
                                  onSave={(text) => updateParagraph(p(), text)}
                                  flushRef={(fn) => { if (fn) flushFns.set(p().id, fn); else flushFns.delete(p().id); }}
                                  onRun={() => void runParagraph(p().id)}
                                />
                              </Show>
                              <Show when={!hidden()[p().id]?.result && (p().results?.msg?.length ?? 0) > 0}>
                                <ResultView results={p().results} noteKey={props.tabKey} paragraphId={p().id} />
                              </Show>
                            </div>
                          </div>
                          <Show when={footerText(p())}>
                            <div class="pfooter">{footerText(p())}</div>
                          </Show>
                        </div>
                      </div>
                    </Show>
                  </>
                );
                }}
              </For>
              <div class={`pg-gap ${gapVisible(n().paragraphs.length) ? "visible" : ""}`}
                onMouseEnter={() => setGapIndex(n().paragraphs.length)}
                onMouseLeave={() => setGapIndex(null)}
              >
                <Show when={gapVisible(n().paragraphs.length)}>
                  <div class="pg-pill">
                    <button onClick={() => void addParagraph()}>+ Insert Paragraph ⌃⌥B</button>
                  </div>
                </Show>
              </div>
            </div>
            <Show when={rulerMarks().length > 0}>
              <div class="pg-ruler">
                <For each={rulerMarks()}>
                  {(m) => (
                    <div
                      class={`pg-mark ${m.cls}`}
                      style={{ top: `${m.top}%` }}
                      onClick={() => selectParagraph(m.pid)}
                    />
                  )}
                </For>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <Show when={moreAt()}>
        {(m) => <PopupMenu x={m().x} y={m().y} items={moreMenu()} onClose={() => setMoreAt(null)} />}
      </Show>
      <Show when={paraMenu()}>
        {(m) => {
          const p = paragraphs().find((x) => x.id === m().pid);
          if (!p) return null;
          return (
            <PopupMenu
              x={m().x} y={m().y}
              items={paragraphItems(p)}
              onClose={() => setParaMenu(null)}
            />
          );
        }}
      </Show>
      <Show when={settingsOpen()}>
        <ZeppelinSettingsDialog
          conn={props.conn}
          note={note()}
          noteId={props.noteId}
          onClose={() => setSettingsOpen(false)}
        />
      </Show>
    </div>
  );
}
