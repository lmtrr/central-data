import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Copy from "lucide-solid/icons/copy";
import { copyText } from "../../contextmenu";
import Info from "lucide-solid/icons/info";
import TextWrap from "lucide-solid/icons/text-wrap";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { latestAttempt, type SparkApplication } from "../../format";
import type { Connection } from "../../connections/types";
import type { ExecutorSummary } from "../../spark/types";
import { appendChunk, lineLevel, type LogChunk, type LogState } from "../../spark/logstate";
import { appDetailStaleMs, sparkQuery } from "./query";
import { reportSuccess, trackLoading } from "../../status";

const DEFAULT_BYTE_LENGTH = 65536;
const FOLLOW_INTERVAL_MS = 2000;
const EMPTY_LOG: LogState = { start: 0, end: 0, text: "" };

interface Props {
  conn: () => Connection;
  app: SparkApplication;
}

export default function ConsolePane(props: Props) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors", () => {
    const attemptId = latestAttempt(props.app)?.attemptId;
    return { appId: props.app.id, ...(attemptId ? { attemptId } : {}) };
  }, () => appDetailStaleMs(props.app));
  const withLogs = createMemo(() =>
    (executors.data() ?? []).filter((e) => e.executorLogs && Object.keys(e.executorLogs).length > 0),
  );
  const [executorId, setExecutorId] = createSignal<string | null>(null);
  const [logType, setLogType] = createSignal<"stdout" | "stderr">("stderr");
  const [follow, setFollow] = createSignal(false);
  const [wrap, setWrap] = createSignal(true);
  const [search, setSearch] = createSignal("");
  const [matchIndex, setMatchIndex] = createSignal(0);
  const [log, setLog] = createSignal<LogState>(EMPTY_LOG);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  trackLoading(() => loading() && log().text === "");
  let scroller: HTMLDivElement | undefined;
  let stickToBottom = true;
  let followTimer: ReturnType<typeof setInterval> | undefined;

  const effectiveExecutor = () => {
    const list = withLogs();
    const chosen = executorId();
    return list.some((e) => e.id === chosen) ? chosen : list[0]?.id ?? null;
  };
  const target = createMemo(() => {
    const id = effectiveExecutor();
    return id == null ? null : `${props.app.id}|${id}|${logType()}`;
  });

  function params(extra: Record<string, unknown>) {
    const attemptId = latestAttempt(props.app)?.attemptId;
    return {
      baseUrl: props.conn().url,
      ...connExtras(props.conn()),
      appId: props.app.id,
      ...(attemptId ? { attemptId } : {}),
      executorId: effectiveExecutor(),
      logType: logType(),
      ...extra,
    };
  }

  async function load(byteLength = DEFAULT_BYTE_LENGTH, offset?: number) {
    const requested = target();
    if (requested == null) return;
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const chunk = await callSidecar<LogChunk>(
        "spark.logs",
        { ...params({ byteLength }), ...(offset !== undefined ? { offset } : {}) },
        props.conn().id,
      );
      if (requested !== target()) return;
      setLog((s) => appendChunk(s, chunk));
      if (stickToBottom) requestAnimationFrame(() => { if (scroller) scroller.scrollTop = scroller.scrollHeight; });
    } catch (e) {
      if (requested !== target()) return;
      const msg = String(e);
      if (msg.includes("-32010")) setNotice(msg.replace(/^.*?:\s*/, ""));
      else setError(msg);
    } finally {
      if (requested === target()) setLoading(false);
    }
  }

  function loadEarlier() {
    const s = log();
    const len = Math.min(DEFAULT_BYTE_LENGTH, s.start);
    if (len <= 0) return;
    void load(len, s.start - len);
  }

  function loadNew() {
    if (loading()) return;
    void load(DEFAULT_BYTE_LENGTH, log().text === "" ? undefined : log().end);
  }

  function setFollowing(on: boolean) {
    setFollow(on);
    clearInterval(followTimer);
    if (!on) return;
    followTimer = setInterval(loadNew, FOLLOW_INTERVAL_MS);
    loadNew();
  }

  onCleanup(() => clearInterval(followTimer));

  function onScroll() {
    if (!scroller) return;
    stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 30;
  }

  const lines = createMemo(() => log().text.split("\n"));
  const matches = createMemo(() => {
    const q = search().toLowerCase();
    if (q === "") return [] as number[];
    return lines().flatMap((l, i) => (l.toLowerCase().includes(q) ? [i] : []));
  });

  function jump(delta: number) {
    const list = matches();
    if (list.length === 0) return;
    const next = (matchIndex() + delta + list.length) % list.length;
    setMatchIndex(next);
    const el = scroller?.querySelector(`[data-line="${list[next]}"]`);
    if (el && scroller) {
      scroller.scrollTop = (el as HTMLElement).offsetTop - scroller.clientHeight / 2;
    }
  }

  function copyAll() {
    void copyText(log().text).then(() => reportSuccess("Log copied"));
  }

  const driverSelected = () => effectiveExecutor() === "driver";
  createEffect(on(target, (current) => {
    setLog(EMPTY_LOG);
    setError(null);
    setNotice(null);
    setLoading(false);
    if (current != null) void load();
  }));

  return (
    <div class="console">
      <div class="toolbar">
        <select value={effectiveExecutor() ?? ""} onChange={(e) => setExecutorId(e.currentTarget.value)}>
          <For each={withLogs()}>
            {(e) => <option value={e.id}>{e.id === "driver" ? "Driver" : `Executor ${e.id}`}</option>}
          </For>
        </select>
        <div class="segmented">
          <button class={logType() === "stdout" ? "active" : ""} onClick={() => setLogType("stdout")}>stdout</button>
          <button class={logType() === "stderr" ? "active" : ""} onClick={() => setLogType("stderr")}>stderr</button>
        </div>
        <button class={follow() ? "active-toggle" : ""} onClick={() => setFollowing(!follow())}>Follow</button>
        <button onClick={loadEarlier} disabled={log().start <= 0 || loading()}>Load earlier</button>
        <input placeholder="Search" value={search()} onInput={(e) => { setSearch(e.currentTarget.value); setMatchIndex(0); }} />
        <Show when={matches().length > 0}>
          <span class="muted">{matchIndex() + 1}/{matches().length}</span>
          <button class="icon-btn" title="Previous" onClick={() => jump(-1)}><ArrowUp /></button>
          <button class="icon-btn" title="Next" onClick={() => jump(1)}><ArrowDown /></button>
        </Show>
        <button class="icon-btn" title="Wrap" onClick={() => setWrap(!wrap())}><TextWrap /></button>
        <button class="icon-btn" title="Copy" onClick={copyAll}><Copy /></button>
      </div>
      <Show when={error()}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={() => void load()}>Retry</button></div>
      </Show>
      <Show when={notice()}>
        <div class="console-note info"><Info size={14} /><span>{notice()}</span></div>
      </Show>
      <Show when={driverSelected()}>
        <div class="console-note">Driver logs are not available for client-mode apps</div>
      </Show>
      <Show when={!driverSelected()}>
        <div
          ref={scroller}
          class={`console-text ${wrap() ? "wrap" : "nowrap"}`}
          onScroll={onScroll}
        >
          <For each={lines()}>
            {(line, i) => (
              <div
                data-line={i()}
                class={`log-line ${lineLevel(line)} ${matches().includes(i()) ? "match" : ""} ${i() === matches()[matchIndex()] ? "current-match" : ""}`}
              >
                {line === "" ? " " : line}
              </div>
            )}
          </For>
          <Show when={log().text === "" && !loading()}>
            <div class="nothing">No log output</div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
