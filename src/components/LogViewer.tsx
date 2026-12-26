import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show } from "solid-js";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Copy from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import FilterInput from "./FilterInput";
import { lastState, withoutColorCodes } from "../colorCodes";
import { copyText } from "../contextmenu";
import { counted } from "../format";
import { errorText, isLogsUnavailable } from "../errorText";
import TextWrap from "lucide-solid/icons/text-wrap";
import { appendChunk, lineLevel, type LogChunk, type LogState } from "../spark/logstate";
import { saveLog, type LogRange } from "../logFile";
import { reportError, reportSuccess, trackLoading } from "../status";
import RetryNote from "./RetryNote";

const DEFAULT_BYTE_LENGTH = 65536;
const FOLLOW_INTERVAL_MS = 2000;
const EMPTY_LOG: LogState = { start: 0, end: 0, text: "" };

interface Props {
  /** The identity of the log. A new value shows a new log, and null means that there is no log to read. */
  target: () => string | null;
  /** Gives a function that reads this log, also after the user opens another log. */
  reader: () => (range: LogRange) => Promise<LogChunk>;
  /** The proposed name when the user saves the log. */
  fileName: () => string;
  /** True while the page did not find the log to read, also after an error. */
  pending?: boolean;
  controls: JSX.Element;
  /** Takes the place of the log text. */
  unavailable?: string;
}

export default function LogViewer(props: Props) {
  const [follow, setFollow] = createSignal(false);
  const [wrap, setWrap] = createSignal(true);
  const [search, setSearch] = createSignal("");
  const [matchIndex, setMatchIndex] = createSignal(0);
  const [errorLine, setErrorLine] = createSignal<number | null>(null);
  const [log, setLog] = createSignal<LogState>(EMPTY_LOG);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  trackLoading(() => loading() && log().text === "");
  let scroller: HTMLDivElement | undefined;
  let stickToBottom = true;
  let followTimer: ReturnType<typeof setInterval> | undefined;

  function clearLog() {
    setLog(EMPTY_LOG);
    setMatchIndex(0);
    setErrorLine(null);
  }

  function scrollToEnd() {
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  async function load(byteLength = DEFAULT_BYTE_LENGTH, offset?: number) {
    const requested = props.target();
    if (requested == null) return;
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const chunk = await props.reader()({ byteLength, ...(offset !== undefined ? { offset } : {}) });
      if (requested !== props.target()) return;
      // The server started a new file with the same name, so the old offsets have no meaning.
      if (offset !== undefined && chunk.total < log().end) {
        clearLog();
        return await load();
      }
      const heightBefore = scroller?.scrollHeight ?? 0;
      const earlier = chunk.start < log().start;
      const matchesBefore = matches().length;
      setLog((s) => appendChunk(s, chunk));
      if (earlier) {
        setMatchIndex((index) => index + matches().length - matchesBefore);
        setErrorLine(null);
      }
      if (earlier && scroller) scroller.scrollTop += scroller.scrollHeight - heightBefore;
      else if (stickToBottom) requestAnimationFrame(scrollToEnd);
      // A busy log grows by more than one chunk between two steps.
      if (follow() && !earlier && offset !== undefined && chunk.end > offset && chunk.end < chunk.total) await load(byteLength, chunk.end);
    } catch (e) {
      if (requested !== props.target()) return;
      if (isLogsUnavailable(e)) setNotice(errorText(e));
      else setError(errorText(e));
    } finally {
      if (requested === props.target()) setLoading(false);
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
    stickToBottom = true;
    scrollToEnd();
    followTimer = setInterval(loadNew, FOLLOW_INTERVAL_MS);
    loadNew();
  }

  onCleanup(() => clearInterval(followTimer));

  function onScroll() {
    if (!scroller) return;
    stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 30;
  }

  const lines = createMemo(() => withoutColorCodes(log().text).split("\n").map(lastState));
  const levels = createMemo(() => lines().map(lineLevel));
  const errorLines = createMemo(() => levels().flatMap((level, i) => (level === "error" ? [i] : [])));
  const matches = createMemo(() => {
    const q = search().toLowerCase();
    if (q === "") return [] as number[];
    return lines().flatMap((l, i) => (l.toLowerCase().includes(q) ? [i] : []));
  });

  const matchSet = createMemo(() => new Set(matches()));
  const currentLine = () => errorLine() ?? matches()[matchIndex()];

  function jump(delta: number) {
    const list = matches();
    if (list.length === 0) return;
    const next = (matchIndex() + delta + list.length) % list.length;
    show(next);
  }

  function show(index: number) {
    setMatchIndex(index);
    setErrorLine(null);
    scrollToLine(matches()[index]);
  }

  function scrollToLine(line: number | undefined) {
    const el = scroller?.querySelector(`[data-line="${line}"]`);
    if (!el || !scroller) return;
    const distance = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += distance - scroller.clientHeight / 2;
  }

  function showNextError() {
    const next = errorLines().find((line) => line > (errorLine() ?? -1)) ?? errorLines()[0];
    setErrorLine(next);
    scrollToLine(next);
  }

  function copyAll() {
    void copyText(lines().join("\n")).then(() => reportSuccess("Log copied")).catch(reportError);
  }

  createEffect(on(props.target, (current) => {
    clearLog();
    setError(null);
    setNotice(null);
    setLoading(false);
    if (current != null) void load();
  }));

  return (
    <div class="console">
      <div class="toolbar">
        {props.controls}
        <button class={follow() ? "active-toggle" : ""} aria-pressed={follow()} onClick={() => setFollowing(!follow())}>Follow</button>
        <button onClick={loadEarlier} disabled={log().start <= 0 || loading()}>Load earlier</button>
        <FilterInput
          placeholder="Search"
          value={search()}
          onChange={(value) => { setSearch(value); show(0); }}
          onEnter={(e) => jump(e.shiftKey ? -1 : 1)}
        />
        <Show when={search() !== "" && matches().length === 0}><span class="muted">No matches</span></Show>
        <Show when={matches().length > 0}>
          <span class="muted">{matchIndex() + 1}/{matches().length}</span>
          <button class="icon-btn" title="Previous" onClick={() => jump(-1)}><ArrowUp /></button>
          <button class="icon-btn" title="Next" onClick={() => jump(1)}><ArrowDown /></button>
        </Show>
        <Show when={errorLines().length > 0}>
          <button title="Go to the next error" onClick={showNextError}>{counted(errorLines().length, "error")}</button>
        </Show>
        <button class="icon-btn" classList={{ active: wrap() }} aria-pressed={wrap()} title="Wrap" onClick={() => setWrap(!wrap())}><TextWrap /></button>
        <button class="icon-btn" title="Copy" onClick={copyAll}><Copy /></button>
        <button class="icon-btn" aria-label="Save" title="Save the complete log" disabled={props.target() === null}
          onClick={() => void saveLog(props.fileName(), props.reader())}><Download /></button>
      </div>
      <Show when={error()}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={() => void load()}>Retry</button></div>
      </Show>
      <Show when={notice()}>
        {(reason) => <RetryNote text={reason()} onRetry={() => void load()} />}
      </Show>
      <Show when={!props.unavailable} fallback={<div class="console-note">{props.unavailable}</div>}>
        <div
          ref={scroller}
          role="region"
          aria-label="Log text"
          tabIndex={0}
          class={`console-text ${wrap() ? "wrap" : "nowrap"}`}
          onScroll={onScroll}
        >
          <For each={lines()}>
            {(line, i) => (
              <div
                data-line={i()}
                class={`log-line ${levels()[i()]} ${matchSet().has(i()) ? "match" : ""} ${i() === currentLine() ? "current-match" : ""}`}
              >
                {line === "" ? " " : line}
              </div>
            )}
          </For>
          <Show when={log().text === "" && !loading() && !props.pending && !error() && !notice()}>
            <div class="nothing">No log output</div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
