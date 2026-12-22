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

export function appendChunk(state: LogState, chunk: LogChunk): LogState {
  if (chunk.text === "") return state;
  // Joined text would hide the lines that are missing in a gap.
  const leavesGap = chunk.start > state.end || chunk.end < state.start;
  if (state.text === "" || leavesGap) return { start: chunk.start, end: chunk.end, text: chunk.text };

  // The offsets of the server count bytes, not characters.
  const bytes = encoder.encode(chunk.text);
  const before = decoder.decode(bytes.subarray(0, Math.max(state.start - chunk.start, 0)));
  const after = chunk.end > state.end ? decoder.decode(bytes.subarray(state.end - chunk.start)) : "";
  return {
    start: Math.min(state.start, chunk.start),
    end: Math.max(state.end, chunk.end),
    text: before + state.text + after,
  };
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
