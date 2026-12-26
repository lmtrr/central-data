import { callSidecar } from "../sidecar";
import { listenToSidecar, onSidecarNotification, SIDECAR_EXIT_METHOD } from "../sidecarEvents";
import { isTerminal } from "./runState";
import type { InterpreterGroup } from "./interpreters";
import type { ZeppelinMsg, ZeppelinNote, ZeppelinParagraph, ZeppelinParagraphSettings } from "./types";

const EVENT_METHOD = "zeppelin.live.event";
const FIRST_NOTE_TIMEOUT_MS = 15_000;
const OUTPUT_INTERVAL_MS = 32;
const MAX_OUTPUT_BLOCKS = 10_000;
const DEFAULT_OUTPUT_TYPE = "TEXT";

/** The offsets of the server from UTC in minutes, for the dates of the cells. */
type ServerOffsets = Record<string, number>;

export type LiveEvent =
  | { op: "NOTE"; data: { note: ZeppelinNote | null; offsets?: ServerOffsets } }
  | { op: "PARAGRAPH"; data: { paragraph: ZeppelinParagraph; offsets?: ServerOffsets } }
  | { op: "PARAGRAPH_ADDED"; data: { paragraph: ZeppelinParagraph; index: number } }
  | { op: "PARAGRAPH_REMOVED"; data: { id: string } }
  | { op: "PARAGRAPH_MOVED"; data: { id: string; index: number } }
  | { op: "PARAGRAPH_APPEND_OUTPUT"; data: { paragraphId: string; index: number; data: string } }
  | { op: "PARAGRAPH_UPDATE_OUTPUT"; data: { paragraphId: string; index: number; type: string; data: string } }
  | { op: "PROGRESS"; data: { id: string; progress: number } }
  | { op: "SAVE_NOTE_FORMS"; data: { formsData: ZeppelinParagraphSettings } }
  /** The new list of the server does not have the note. */
  | { op: "NOTE_MISSING"; data: object }
  | { op: "NOTE_RUNNING_STATUS"; data: { status: boolean } }
  | { op: "ERROR_INFO" | "AUTH_INFO" | "SESSION_LOGOUT"; data: { info?: string } }
  | { op: "CLOSED"; data: { reason?: string; refusedOrigin?: string } };

export interface ZeppelinCompletion {
  name: string;
  value: string;
  meta?: string | null;
}

export interface LiveSession {
  close(): void;
  complete(paragraphId: string, buffer: string, cursor: number): Promise<ZeppelinCompletion[]>;
  interpreters(): Promise<InterpreterGroup[]>;
  setDefaultInterpreter(group: string): Promise<void>;
  /** Replaces all values of the note forms. */
  saveNoteParams(params: Record<string, unknown>): Promise<void>;
}

export type SidecarApi = <T>(method: string, extra?: Record<string, unknown>) => Promise<T>;

function withOutput(p: ZeppelinParagraph, index: number, change: (old: ZeppelinMsg | undefined) => ZeppelinMsg): ZeppelinParagraph {
  const msg = [...(p.results?.msg ?? [])];
  msg[index] = change(msg[index]);
  for (let i = 0; i < index; i++) msg[i] ??= { type: DEFAULT_OUTPUT_TYPE, data: "" };
  return { ...p, results: { ...p.results, msg } };
}

// Zeppelin 0.12 sends no RUNNING status for some interpreters. Output shows that the wait is over.
function asRunning(p: ZeppelinParagraph): ZeppelinParagraph {
  return p.status === "PENDING" ? { ...p, status: "RUNNING" } : p;
}

// Zeppelin can send the first output of a run before its RUNNING status, which has no output.
function withEarlyOutput(server: ZeppelinParagraph, local: ZeppelinParagraph): ZeppelinParagraph {
  const sameRun = server.status === "RUNNING" && local.status === "RUNNING";
  return sameRun && !server.results ? { ...server, results: local.results } : server;
}

function patchById(paragraphs: ZeppelinParagraph[], id: string, change: (p: ZeppelinParagraph) => ZeppelinParagraph): ZeppelinParagraph[] {
  return paragraphs.map((p) => (p.id === id ? change(p) : p));
}

/** Applies one server event to the paragraphs. `keepsLocalEdit` tells which paragraphs have text that is not saved. */
export function applyLiveEvent(
  paragraphs: ZeppelinParagraph[],
  event: LiveEvent,
  keepsLocalEdit: (id: string) => boolean,
): ZeppelinParagraph[] {
  switch (event.op) {
    case "PARAGRAPH": {
      return patchById(paragraphs, event.data.paragraph.id, (local) => {
        const server = withEarlyOutput(event.data.paragraph, local);
        return keepsLocalEdit(local.id) ? { ...server, title: local.title, text: local.text } : server;
      });
    }
    case "PARAGRAPH_ADDED": {
      const { paragraph, index } = event.data;
      if (paragraphs.some((p) => p.id === paragraph.id)) return paragraphs;
      return [...paragraphs.slice(0, index), paragraph, ...paragraphs.slice(index)];
    }
    case "PARAGRAPH_REMOVED":
      return paragraphs.filter((p) => p.id !== event.data.id);
    case "PARAGRAPH_MOVED": {
      const moved = paragraphs.find((p) => p.id === event.data.id);
      if (!moved) return paragraphs;
      const rest = paragraphs.filter((p) => p !== moved);
      return [...rest.slice(0, event.data.index), moved, ...rest.slice(event.data.index)];
    }
    case "PARAGRAPH_APPEND_OUTPUT": {
      const { paragraphId, index, data } = event.data;
      // Zeppelin can send the last lines again after the end of the run, which already gave the complete output.
      return patchById(paragraphs, paragraphId, (p) => isTerminal(p.status) ? p : withOutput(asRunning(p), index, (old) => ({
        type: old?.type ?? DEFAULT_OUTPUT_TYPE, data: (old?.data ?? "") + data,
      })));
    }
    case "PARAGRAPH_UPDATE_OUTPUT": {
      const { paragraphId, index, type, data } = event.data;
      return patchById(paragraphs, paragraphId, (p) => withOutput(data ? asRunning(p) : p, index, () => ({ type, data })));
    }
    default:
      return paragraphs;
  }
}

interface EventParams {
  sessionId: string;
  op: string;
  data: unknown;
}

type Output = Extract<LiveEvent, { op: "PARAGRAPH_APPEND_OUTPUT" | "PARAGRAPH_UPDATE_OUTPUT" }>;

/** Merge adjacent chunks before CodeMirror and the result view see each line. */
function outputBuffer(emit: (event: LiveEvent) => void) {
  let pending: Output | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    pending = undefined;
  }
  function flush() {
    const event = pending;
    clear();
    if (event) emit(event);
  }
  function push(event: LiveEvent) {
    if (event.op !== "PARAGRAPH_APPEND_OUTPUT" && event.op !== "PARAGRAPH_UPDATE_OUTPUT") {
      if (pending && event.op !== "PROGRESS") flush();
      emit(event);
      return;
    }
    if (pending && (pending.data.paragraphId !== event.data.paragraphId || pending.data.index !== event.data.index)) flush();
    if (!pending) timer = setTimeout(flush, OUTPUT_INTERVAL_MS);
    if (pending && event.op === "PARAGRAPH_APPEND_OUTPUT") pending.data.data += event.data.data;
    else pending = structuredClone(event);
  }
  return { push, clear };
}

/** Opens the WebSocket session of a note in the sidecar. Returns null when the server gives no live connection. */
export async function openLiveSession(
  api: SidecarApi,
  noteId: string,
  onEvent: (event: LiveEvent) => void,
): Promise<LiveSession | null> {
  let sessionId: string | undefined;
  let firstNoteTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let stoppedDuringOpen = false;
  const output = outputBuffer(onEvent);
  // The first events can arrive before the answer that carries the session id.
  const early: EventParams[] = [];
  const deliver = (params: EventParams) => {
    if (closed) return;
    const source = (params.data as { noteId?: string } | null)?.noteId;
    if (source && source !== noteId) return;
    const event = { op: params.op, data: params.data } as LiveEvent;
    if (event.op === "PARAGRAPH_APPEND_OUTPUT" || event.op === "PARAGRAPH_UPDATE_OUTPUT") {
      if (!Number.isInteger(event.data?.index) || event.data.index < 0 ||
        event.data.index >= MAX_OUTPUT_BLOCKS || typeof event.data.data !== "string") return;
    }
    if (event.op === "NOTE") {
      if (event.data?.note?.id !== noteId || !Array.isArray(event.data.note.paragraphs)) return;
      clearTimeout(firstNoteTimer);
    }
    output.push(event);
    if (["CLOSED", "SESSION_LOGOUT", "AUTH_INFO"].includes(event.op)) session.close();
  };
  const offEvents = onSidecarNotification<EventParams>(EVENT_METHOD, (params) => {
    if (sessionId === undefined) early.push(params);
    else if (params.sessionId === sessionId) deliver(params);
  });
  const offExit = onSidecarNotification(SIDECAR_EXIT_METHOD, () => {
    if (sessionId === undefined) stoppedDuringOpen = true;
    else deliver({ sessionId, op: "CLOSED", data: { reason: "the sidecar stopped" } });
  });
  const stopListening = () => { offEvents(); offExit(); };

  try {
    await listenToSidecar();
    const opened = await api<{ sessionId?: string } | null>("zeppelin.live.open", { noteId });
    if (!opened?.sessionId || stoppedDuringOpen) {
      stopListening();
      return null;
    }
    sessionId = opened.sessionId;
  } catch (e) {
    console.warn("no live connection to Zeppelin, the app polls", e);
    stopListening();
    return null;
  }
  const session: LiveSession = {
    close() {
      if (closed) return;
      closed = true;
      output.clear();
      clearTimeout(firstNoteTimer);
      stopListening();
      // The address of the server would open the SSH tunnel of a removed connection again.
      void callSidecar("zeppelin.live.close", { sessionId }).catch(() => undefined);
    },
    async complete(paragraphId, buffer, cursor) {
      if (closed) return [];
      const answers = await api<ZeppelinCompletion[]>("zeppelin.live.complete", { sessionId, paragraphId, buf: buffer, cursor });
      return closed ? [] : answers;
    },
    interpreters: () => api("zeppelin.live.interpreters", { sessionId }),
    setDefaultInterpreter: group => api("zeppelin.live.defaultInterpreter", { sessionId, group }),
    saveNoteParams: params => api("zeppelin.live.noteParams", { sessionId, params }),
  };
  // A successful WebSocket handshake does not confirm that GET_NOTE succeeded.
  firstNoteTimer = setTimeout(() => {
    session.close();
    onEvent({ op: "CLOSED", data: { reason: "Zeppelin did not send the requested note" } });
  }, FIRST_NOTE_TIMEOUT_MS);
  for (const params of early) {
    if (params.sessionId !== sessionId) continue;
    deliver(params);
    if (closed) return null;
  }
  early.length = 0;
  return session;
}
