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
const MAX_CHARS = 2_000_000;

/** Removes the oldest lines of a log that is too long. */
function keepEnd(state: LogState): LogState {
  if (state.text.length <= MAX_CHARS) return state;
  const cut = state.text.indexOf("\n", state.text.length - MAX_CHARS) + 1;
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
  const before = decoder.decode(bytes.subarray(0, Math.max(state.start - chunk.start, 0)));
  const after = chunk.end > state.end ? decoder.decode(bytes.subarray(state.end - chunk.start)) : "";
  const joined = {
    start: Math.min(state.start, chunk.start),
    end: Math.max(state.end, chunk.end),
    text: before + state.text + after,
  };
  // The user asked for the earlier lines, so they stay.
  return after ? keepEnd(joined) : joined;
}

export type LineLevel = "error" | "warn" | "info" | "debug" | "none";

const LEVELS: [RegExp, LineLevel][] = [
  [/\b(ERROR|FATAL|Exception|Caused by)\b/, "error"],
  [/\bWARN\b/, "warn"],
  [/\bINFO\b/, "info"],
  [/\b(DEBUG|TRACE)\b/, "debug"],
];

export function lineLevel(line: string): LineLevel {
  for (const [pattern, level] of LEVELS) {
    if (pattern.test(line)) return level;
  }
  return "none";
}
