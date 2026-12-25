import { cellAtLine, isInCell, type PlacedCell } from "./placedCell";
import { comparePositions, isPosition, type TextEdit } from "./positions";

interface RenamedNote {
  uri: string;
  version: number;
  cells: PlacedCell[];
}

interface DocumentChange {
  textDocument?: { uri?: string; version?: number | null };
  edits?: TextEdit[];
}

export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: DocumentChange[];
}

function isEditOfOneCell(cells: PlacedCell[], edit: TextEdit | undefined): boolean {
  const { start, end } = edit?.range ?? {};
  if (!isPosition(start) || !isPosition(end) || typeof edit?.newText !== "string") return false;
  if (comparePositions(start, end) > 0) return false;
  const cell = cellAtLine(cells, start.line);
  return !!cell && isInCell(start, cell) && isInCell(end, cell);
}

function hasOverlap(edits: TextEdit[]): boolean {
  const sorted = [...edits].sort((a, b) => comparePositions(a.range.start, b.range.start));
  return sorted.some((edit, i) => i > 0 && comparePositions(sorted[i - 1].range.end, edit.range.start) > 0);
}

/** Refuses a rename that changes another document, an old version, more than one cell in one edit, or a text two times. */
export function isValidRename(note: RenamedNote, rename: WorkspaceEdit): boolean {
  const documents = rename.documentChanges ?? [];
  if (!Array.isArray(documents)) return false;
  const isOfNote = ({ textDocument }: DocumentChange) =>
    textDocument?.uri === note.uri && (textDocument.version == null || textDocument.version === note.version);
  if (!documents.every((change) => change && isOfNote(change))) return false;
  const changes = Object.entries(rename.changes ?? {});
  if (changes.some(([uri]) => uri !== note.uri)) return false;
  const lists: unknown[] = [...changes.map(([, edits]) => edits), ...documents.map((change) => change.edits)];
  if (!lists.every(Array.isArray)) return false;
  const edits = lists.flat() as TextEdit[];
  return edits.every((edit) => isEditOfOneCell(note.cells, edit)) && !hasOverlap(edits);
}
