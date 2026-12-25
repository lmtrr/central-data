export interface Position { line: number; character: number }
export interface Range { start: Position; end: Position }
export interface TextEdit { range: Range; newText: string }

export function isPosition(value: unknown): value is Position {
  const v = value as Position;
  return typeof v === "object" && v !== null && typeof v.line === "number" && typeof v.character === "number";
}

export const comparePositions = (a: Position, b: Position) => a.line - b.line || a.character - b.character;

/** Changes each position in a message. */
export function mapPositions(value: unknown, map: (position: Position) => Position): unknown {
  if (Array.isArray(value)) return value.map((item) => mapPositions(item, map));
  if (typeof value !== "object" || value === null) return value;
  if (isPosition(value)) return map(value);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPositions(item, map)]));
}

function positionAt(text: string, offset: number): Position {
  let line = 0;
  let lineStart = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, character: offset - lineStart };
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** One edit that changes `before` into `after`. */
export function singleEdit(before: string, after: string): TextEdit {
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before[prefix] === after[prefix]) prefix++;
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) prefix--;
  let suffix = 0;
  while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix--;
  return {
    range: { start: positionAt(before, prefix), end: positionAt(before, before.length - suffix) },
    newText: after.slice(prefix, after.length - suffix),
  };
}
