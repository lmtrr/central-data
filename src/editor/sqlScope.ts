import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

type Node = ReturnType<typeof syntaxTree>["topNode"];
/** The columns of each table, by the normalized name of the table. */
export type Fields = Map<string, string[]>;
export type Token = { name: string; text: string; from: number; to: number; group?: Node; projection?: string[] };
export type Source = { ref: string; fields: string[]; isFilter: boolean };
export type Scope = { tokens: Token[]; local: Fields };
type Query = { state: EditorState; pos: number; fields: Fields };

const PARSE_LIMIT_MS = 200;
const MAX_QUERY_DEPTH = 12;
const TABLE_PATH = /^[\w$]+(?:\.[\w$]+)*$/;
const SELECT = /^select$/i;
const SUBQUERY = /^\(\s*(select|with)\b/i;

export const normalize = (name: string) => name.replace(/`([\w$]+)`/g, "$1").toLowerCase();
export const isTablePath = (name: string) => TABLE_PATH.test(name);
export const isIdentifier = (token: Token | undefined) => !!token?.name.endsWith("Identifier");
export const normalizedFields = (columns: Fields): Fields => new Map([...columns].map(([key, names]) => [normalize(key), names]));
export const selectIndex = (tokens: Token[]) => tokens.findIndex(token => SELECT.test(token.text));

const isSetOperation = (token: Token) => token.name === "Keyword" && /^(union|except|intersect)$/i.test(token.text);
const contains = ({ from, to }: { from: number; to: number }, pos: number) => from < pos && pos < to;

// The editor parses a long or slow cell in parts. A part of the tree hides statements,
// and it hides the FROM clause after the cursor.
export function parsedTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, PARSE_LIMIT_MS) ?? syntaxTree(state);
}

export function tokensOf(state: EditorState, node: Node): Token[] {
  const tokens: Token[] = [];
  for (let part = node.firstChild; part; part = part.nextSibling) {
    if (part.name.endsWith("Comment") || part.name === "(" || part.name === ")") continue;
    const text = state.sliceDoc(part.from, part.to).trim();
    tokens.push({ name: part.name, text, from: part.from, to: part.to, group: part.name === "Parens" ? part : undefined });
  }
  return tokens;
}

/** Gives the innermost query with the cursor. */
export function scopeAt(state: EditorState, pos: number, fields: Fields): Scope | undefined {
  const tree = parsedTree(state);
  if (/Comment|String/.test(tree.resolveInner(pos, -1).name)) return;
  const node = tree.topNode.childBefore(pos);
  if (node?.name !== "Statement" || (node.to < pos && state.sliceDoc(node.to, pos).trim())) return;
  return queryScope({ state, pos, fields }, node, new Map(), 0);
}

function queryScope(query: Query, node: Node, inherited: Fields, depth: number): Scope | undefined {
  if (depth > MAX_QUERY_DEPTH) return;
  const { state, pos, fields } = query;
  const tokens = tokensOf(state, node);
  const local = new Map(inherited);
  const inner = (group: Node) => queryScope(query, group, local, depth + 1);
  const common = commonTables(tokens);
  for (const { name, group } of common.tables) {
    if (contains(group, pos)) return inner(group);
    local.set(normalize(name), projected(inner(group), fields));
  }
  if (common.end === undefined) return;

  const isClosed = node.name === "Parens" && pos >= node.to;
  const branch = branchAt(tokens.slice(common.end), pos, isClosed);
  for (const token of branch) {
    if (!token.group) continue;
    const isSubquery = SUBQUERY.test(token.text);
    if (contains(token, pos)) {
      const target = isSubquery ? token.group : subqueryAt(state, token.group, pos);
      if (target) return inner(target);
    }
    if (isSubquery) token.projection = projected(inner(token.group), fields);
  }
  return { tokens: branch, local };
}

/** Gives the tables of a WITH clause. The end is absent when the clause is not complete. */
function commonTables(tokens: Token[]): { tables: { name: string; group: Node }[]; end?: number } {
  const first = tokens.findIndex(token => /^with$/i.test(token.text));
  const tables: { name: string; group: Node }[] = [];
  if (first < 0) return { tables, end: 0 };
  for (let i = first + 1; ; i += 4) {
    const [name, as, query, next] = tokens.slice(i, i + 4);
    if (!isIdentifier(name) || !/^as$/i.test(as?.text) || !query?.group) return { tables };
    tables.push({ name: name.text, group: query.group });
    if (next?.text !== ",") return { tables, end: i + 3 };
  }
}

/** Each branch of a set operation has its own aliases. The first branch gives the output names, so a closed query uses it. */
function branchAt(tokens: Token[], pos: number, isClosed: boolean): Token[] {
  const end = tokens.findIndex(token => isSetOperation(token) && (isClosed || pos <= token.to));
  const before = end < 0 ? tokens : tokens.slice(0, end);
  return before.slice(before.findLastIndex(isSetOperation) + 1);
}

/** Finds a query in parentheses that are not a query, for example those of a function. */
function subqueryAt(state: EditorState, group: Node, pos: number): Node | undefined {
  for (let node: Node | null = group.resolveInner(pos, -1); node && node.from > group.from; node = node.parent) {
    if (node.name === "Parens" && SUBQUERY.test(state.sliceDoc(node.from, node.to))) return node;
  }
}

/** Gives the names of the output columns. */
function projected(scope: Scope | undefined, fields: Fields): string[] {
  if (!scope) return [];
  const refs = outputSources(scope.tokens, fields, scope.local);
  return [...new Set(selectItems(scope.tokens).flatMap(item => outputNames(item, refs)))];
}

function selectItems(tokens: Token[]): Token[][] {
  const select = selectIndex(tokens);
  if (select < 0) return [];
  const list = tokens.slice(select + 1);
  const end = list.findIndex(token => /^(from|;)$/i.test(token.text));
  const items: Token[][] = [];
  let item: Token[] = [];
  for (const token of end < 0 ? list : list.slice(0, end)) {
    if (token.text === ",") {
      items.push(item);
      item = [];
    } else if (item.length || !/^(distinct|all)$/i.test(token.text)) item.push(token);
  }
  return [...items, item];
}

function outputNames(item: Token[], refs: Source[]): string[] {
  const end = item.at(-1);
  if (!end) return [];
  if (end.text === "*") {
    const ref = normalize(item.slice(0, -1).map(part => part.text).join("")).replace(/\.$/, "");
    return ref ? sourceNamed(ref, refs)?.fields ?? [] : refs.flatMap(source => source.fields);
  }
  const canBeName = isIdentifier(end) || /^(Keyword|Builtin|Type)$/.test(end.name);
  const isNamed = item.length === 1 || /^as$/i.test(item.at(-2)!.text) || (item.length === 2 && isIdentifier(item[0]));
  const name = canBeName && isNamed ? end.text.split(".").at(-1)!.replace(/^`|`$/g, "") : "";
  return name ? [name] : [];
}

/** Gives the tables of FROM and JOIN, or no table when the app does not understand one of them. */
export function sources(tokens: Token[], schema: Fields, local?: Fields): Source[] {
  const found: Source[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!/^(from|join)$/i.test(tokens[i].text)) continue;
    const table = tokens[i + 1];
    if (!table?.projection && (!isIdentifier(table) || !isTablePath(normalize(table.text)))) return [];
    const alias = tokens[i + (/^as$/i.test(tokens[i + 2]?.text) ? 3 : 2)];
    const ref = alias?.name === "Identifier" || alias?.name === "QuotedIdentifier" ? alias.text : table.text;
    if (found.some(source => normalize(source.ref) === normalize(ref))) return [];
    const key = normalize(table.text);
    const isFilter = /^(semi|anti)$/i.test(tokens[i - 1]?.text);
    found.push({ ref, fields: table.projection ?? local?.get(key) ?? schema.get(key) ?? [], isFilter });
  }
  return found;
}

/** A table without an alias also has its short name, for example "orders" for "sales.orders". */
export function sourceNamed(name: string, tables: Source[]): Source | undefined {
  return tables.find(table => normalize(table.ref) === name || normalize(table.ref).endsWith("." + name));
}

/** The right side of a semi or anti join has no columns in the result. */
export function outputSources(tokens: Token[], schema: Fields, local?: Fields): Source[] {
  return sources(tokens, schema, local).filter(source => !source.isFilter);
}
