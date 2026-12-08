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

export function appendChunk(state: LogState, chunk: LogChunk): LogState {
  if (chunk.text === "") return state;
  const overlapStart = Math.max(chunk.start, state.start);
  const overlapEnd = Math.min(chunk.end, state.end);
  let text = state.text;
  let start = state.start;
  let end = state.end;
  if (chunk.start < state.start) {
    const prefix = chunk.text.slice(0, Math.min(overlapStart, chunk.end) - chunk.start);
    text = prefix + text;
    start = chunk.start;
  }
  if (chunk.end > state.end) {
    const suffix = chunk.text.slice(Math.max(overlapEnd, chunk.start) - chunk.start);
    text += suffix;
    end = chunk.end;
  }
  if (state.text === "") return { start: chunk.start, end: chunk.end, text: chunk.text };
  return { start, end, text };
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
