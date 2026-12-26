export interface LogChunk {
  start: number;
  end: number;
  total: number;
  text: string;
}

export interface LogState {
  start: number;
  end: number;
  text: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

// A log that the user follows for a long time would fill the memory.
export const MAX_LOG_CHARS = 2_000_000;
// Each cut moves all lines of the page, which takes time. One cut thus removes the text of many steps.
const CHARS_AFTER_CUT = 1_500_000;

/** Removes the oldest lines of a log that is too long. */
export function keepEnd(state: LogState): LogState {
  if (state.text.length <= MAX_LOG_CHARS) return state;
  const cut = state.text.indexOf("\n", state.text.length - CHARS_AFTER_CUT) + 1;
  if (cut === 0) return state;
  return { ...state, start: state.start + encoder.encode(state.text.slice(0, cut)).length, text: state.text.slice(cut) };
}

export function appendChunk(state: LogState, chunk: LogChunk): LogState {
  if (chunk.text === "") return state;
  // Joined text would hide the lines that are missing in a gap.
  const leavesGap = chunk.start > state.end || chunk.end < state.start;
  if (state.text === "" || leavesGap) return { start: chunk.start, end: chunk.end, text: chunk.text };

  // The offsets of the server count bytes, not characters.
  const bytes = encoder.encode(chunk.text);
  // A byte that is not UTF-8 becomes a character of three bytes, so a chunk without an overlap keeps its full text.
  const before = chunk.end === state.start ? chunk.text
    : decoder.decode(bytes.subarray(0, Math.max(state.start - chunk.start, 0)));
  const after = chunk.end > state.end ? decoder.decode(bytes.subarray(state.end - chunk.start)) : "";
  return {
    start: Math.min(state.start, chunk.start),
    end: Math.max(state.end, chunk.end),
    text: before + state.text + after,
  };
}

export type LineLevel = "error" | "warn" | "info" | "debug" | "none";

const LEVEL_WORDS: Record<string, LineLevel> = {
  ERROR: "error", FATAL: "error", CRITICAL: "error", SEVERE: "error",
  WARN: "warn", WARNING: "warn",
  INFO: "info",
  DEBUG: "debug", TRACE: "debug",
};
const LEVEL_WORD = new RegExp(`\\b(${Object.keys(LEVEL_WORDS).join("|")})\\b`);
const FAILURE = /\b(?:Caused by|Traceback)\b|(?:Exception|Error)\b/;
const STACK_FRAME = /^\s*at /;

export function lineLevel(line: string): LineLevel {
  const word = LEVEL_WORD.exec(line)?.[1];
  if (word) return LEVEL_WORDS[word];
  return FAILURE.test(line) && !STACK_FRAME.test(line) ? "error" : "none";
}
