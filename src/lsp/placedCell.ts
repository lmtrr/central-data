import type { Position, Range } from "./positions";

/** A notebook cell at its place in the document that the language server sees. */
export interface PlacedCell {
  id: string;
  uri: string;
  lines: string[];
  /** The line of the cell that held the interpreter directive, or -1. */
  directiveLine: number;
  /** The number of characters that the directive took from that line. */
  shift: number;
  start: number;
}

const DIRECTIVE = /^\s*%[\w.-]+(\([^)]*\))?[ \t]*/;

/** The code of a cell without the interpreter directive. The number of lines stays the same. */
function cellCode(text: string): Pick<PlacedCell, "lines" | "directiveLine" | "shift"> {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  const match = first === -1 ? null : DIRECTIVE.exec(lines[first]);
  if (!match) return { lines, directiveLine: -1, shift: 0 };
  lines[first] = lines[first].slice(match[0].length);
  return { lines, directiveLine: first, shift: match[0].length };
}

/** Puts the cells one below the other. */
export function placeCells(cells: { id: string; uri: string; text: string }[], firstLine: number): PlacedCell[] {
  let start = firstLine;
  return cells.map(({ id, uri, text }) => {
    const placed = { id, uri, start, ...cellCode(text) };
    start += placed.lines.length;
    return placed;
  });
}

/** Changes the text of one cell, and moves the cells below it. */
export function withCellText(cells: PlacedCell[], uri: string, text: string): PlacedCell[] {
  let start = cells[0].start;
  return cells.map((cell) => {
    const placed = cell.uri === uri ? { ...cell, ...cellCode(text), start } : { ...cell, start };
    start += placed.lines.length;
    return placed;
  });
}

export function cellAtLine(cells: PlacedCell[], line: number): PlacedCell | undefined {
  return cells.find((cell) => line >= cell.start && line < cell.start + cell.lines.length);
}

/** Tells if the cell has a position of the document of the server. */
export function isInCell(position: Position, cell: PlacedCell): boolean {
  const line = cell.lines[position.line - cell.start];
  return line !== undefined && Number.isInteger(position.character) && position.character >= 0 && position.character <= line.length;
}

const shiftOf = (cell: PlacedCell, line: number) => (line === cell.directiveLine ? cell.shift : 0);

export function toServerPosition(position: Position, cell: PlacedCell): Position {
  return { line: position.line + cell.start, character: Math.max(0, position.character - shiftOf(cell, position.line)) };
}

/** A position outside the cell goes to the nearest end of the cell. */
export function toCellPosition(position: Position, cell: PlacedCell): Position {
  const line = position.line - cell.start;
  const last = cell.lines.length - 1;
  if (line < 0) return { line: 0, character: 0 };
  if (line > last) return { line: last, character: cell.lines[last].length + shiftOf(cell, last) };
  return { line, character: position.character + shiftOf(cell, line) };
}

export function toCellRange(range: Range, cell: PlacedCell): Range {
  return { start: toCellPosition(range.start, cell), end: toCellPosition(range.end, cell) };
}
