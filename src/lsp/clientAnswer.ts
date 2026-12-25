import { cellAtLine, toCellPosition, toCellRange, type PlacedCell } from "./placedCell";
import { isPosition, type Range, type TextEdit } from "./positions";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape depends on the message
type Json = Record<string, any>;

interface Location { uri: string; range: Range }

/** The mark of a location in the prelude, which no cell shows. */
const DROPPED = Symbol("dropped");

/** Changes an answer about note documents into an answer about their cells. */
class ClientAnswer {
  constructor(
    private readonly requester: PlacedCell | null,
    /** Gives nothing for a file that is not a note document. */
    private readonly cellsOf: (uri: string) => PlacedCell[] | undefined,
  ) {}

  convert(item: unknown): unknown {
    if (Array.isArray(item)) return item.map((child) => this.convert(child)).filter((child) => child !== DROPPED);
    if (typeof item !== "object" || item === null) return item;
    const node = item as Json;
    if (isPosition(node)) return this.requester ? toCellPosition(node, this.requester) : node;
    if (this.requester && Array.isArray(node.additionalTextEdits)) return this.completion(node, this.requester);
    if (typeof node.uri === "string" && node.range) return this.location(node, { uri: node.uri, range: node.range });
    if (typeof node.targetUri === "string") return this.link(node);
    if (node.changes || node.documentChanges) return { changes: this.changes(node) };
    return this.fields(node);
  }

  private fields(node: Json): Json {
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, this.convert(child)]));
  }

  private locate({ uri, range }: Location): Location | typeof DROPPED | null {
    const cells = this.cellsOf(uri);
    if (!cells) return null;
    const cell = cellAtLine(cells, range.start.line);
    return cell ? { uri: cell.uri, range: toCellRange(range, cell) } : DROPPED;
  }

  private location(node: Json, place: Location): Json | typeof DROPPED {
    const location = this.locate(place);
    if (location === null) return node;
    return location === DROPPED ? DROPPED : { ...node, ...location };
  }

  private link(node: Json): Json | typeof DROPPED {
    const target = this.locate({ uri: node.targetUri, range: node.targetRange });
    if (target === DROPPED) return DROPPED;
    const originSelectionRange = this.convert(node.originSelectionRange);
    if (target === null) return { ...node, originSelectionRange };
    const selection = this.locate({ uri: node.targetUri, range: node.targetSelectionRange });
    return {
      ...node,
      originSelectionRange,
      targetUri: target.uri,
      targetRange: target.range,
      targetSelectionRange: selection && selection !== DROPPED ? selection.range : target.range,
    };
  }

  // CodeMirror applies extra completion edits to the current cell only. Do not clamp
  // an import in the prelude or another cell to the start of the interpreter directive.
  private completion({ additionalTextEdits, ...rest }: Json, cell: PlacedCell): Json {
    const local = (additionalTextEdits as TextEdit[]).filter(({ range }) =>
      range.start.line >= cell.start && range.end.line < cell.start + cell.lines.length);
    return { ...this.convert(rest) as Json, additionalTextEdits: this.convert(local) };
  }

  private changes(node: Json): Record<string, TextEdit[]> {
    const documents = ((node.documentChanges ?? []) as Json[]).filter((change) => change.textDocument && change.edits);
    const editsByUri: [string, TextEdit[]][] = [
      ...Object.entries((node.changes ?? {}) as Record<string, TextEdit[]>),
      ...documents.map((change): [string, TextEdit[]] => [change.textDocument.uri, change.edits]),
    ];
    const changes: Record<string, TextEdit[]> = {};
    for (const [uri, edit] of editsByUri.flatMap(([uri, edits]) => edits.map((edit) => [uri, edit] as const))) {
      const place = { uri, range: edit.range };
      const target = this.locate(place) ?? place;
      if (target !== DROPPED) (changes[target.uri] ??= []).push({ ...edit, range: target.range });
    }
    return changes;
  }
}

export function answerForClient(
  result: unknown, requester: PlacedCell | null, cellsOf: (uri: string) => PlacedCell[] | undefined,
): unknown {
  const converted = new ClientAnswer(requester, cellsOf).convert(result);
  return converted === DROPPED ? null : converted;
}
