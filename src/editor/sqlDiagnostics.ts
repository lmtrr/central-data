import { linter, type Diagnostic } from "@codemirror/lint";
import {
  type Fields, isIdentifier, isTablePath, normalize, normalizedFields, outputSources, parsedTree, selectIndex, type Source, type Token,
  tokensOf,
} from "./sqlScope";

// The checks understand only one SELECT with simple joins. "VERSION AS OF 3" and a sample come before the alias of a table.
const OTHER_QUERY = /^(union|except|intersect|with)$/i;
const OTHER_SOURCE = /^(using|lateral|natural|,|pivot|unpivot|of|tablesample)$/i;

const hasField = (source: Source, field: string) => source.fields.some(name => name.toLowerCase() === field);

export function sqlDiagnostics(columns: Fields, listed: ReadonlySet<string>) {
  const fields = normalizedFields(columns);
  return linter(({ state }) => parsedTree(state).topNode.getChildren("Statement").flatMap(node => {
    const tokens = tokensOf(state, node);
    if (selectIndex(tokens) < 0 || tokens.some(token => token.name === "Keyword" && OTHER_QUERY.test(token.text))) return [];
    return [...schemaWarnings(tokens, fields, listed), ...planHints(tokens)];
  }));
}

function schemaWarnings(tokens: Token[], fields: Fields, listed: ReadonlySet<string>): Diagnostic[] {
  const select = selectIndex(tokens);
  const from = tokens.findIndex(token => /^from$/i.test(token.text));
  if (from <= select || tokens.slice(from).some(token => OTHER_SOURCE.test(token.text))) return [];
  if (tokens.some(token => token.name === "Parens" && /\bselect\b/i.test(token.text))) return [];
  const refs = outputSources(tokens, fields);
  if (!refs.length) return [];
  const tables = tokens.filter((_, i) => i > from && /^(from|join)$/i.test(tokens[i - 1].text));
  const selected = tokens.filter((token, i) =>
    i > select && i < from && isSelectedColumn(tokens, i) && !isEarlierAlias(token, tokens.slice(select, i)));
  return [
    ...tables.flatMap(token => warning(token, tableProblem(token, fields, listed))),
    ...selected.flatMap(token => warning(token, columnProblem(token, refs))),
  ];
}

const warning = ({ from, to }: Token, message: string | undefined): Diagnostic[] =>
  (message ? [{ from, to, message, severity: "warning", source: "Local Spark schema" }] : []);

function isSelectedColumn(tokens: Token[], i: number): boolean {
  return isIdentifier(tokens[i]) && /^(select|distinct|,|all)$/i.test(tokens[i - 1].text) && /^(from|as|,)$/i.test(tokens[i + 1].text);
}

/** Spark 3.4 and later can read the alias of an earlier item of the same SELECT. */
function isEarlierAlias({ text }: Token, before: Token[]): boolean {
  const name = normalize(text).split(".")[0];
  return before.some((token, i) => isIdentifier(token) && normalize(token.text) === name &&
    !isSelectedColumn(before, i) && before[i + 1]?.text === ",");
}

function tableProblem({ text }: Token, fields: Fields, listed: ReadonlySet<string>): string | undefined {
  const id = normalize(text);
  // The name can have a form such as ${day}. Zeppelin puts a value there before it runs the query.
  if (id.includes("$") || !id.includes(".") || fields.has(id) || !listed.has(id.slice(0, id.lastIndexOf(".")))) return;
  return `${text} is not in the local table list. Refresh SHOW TABLES to check.`;
}

function columnProblem({ text }: Token, refs: Source[]): string | undefined {
  const id = normalize(text);
  if (!isTablePath(id)) return;
  const dot = id.lastIndexOf(".");
  const name = id.slice(dot + 1);
  if (dot < 0) return bareColumnProblem(text, name, refs);
  const ref = id.slice(0, dot);
  const source = refs.find(s => normalize(s.ref) === ref || normalize(s.ref).endsWith("." + ref));
  if (source) return source.fields.length && !hasField(source, name) ? `${name} is not in the local schema for ${source.ref}.` : undefined;
  // The first part can also be a column with fields.
  const isUnknown = !ref.includes(".") && refs.every(s => s.fields.length && !hasField(s, ref));
  return isUnknown ? `Unknown alias ${ref} in this SELECT.` : undefined;
}

function bareColumnProblem(text: string, name: string, refs: Source[]): string | undefined {
  const hits = refs.filter(source => hasField(source, name)).length;
  if (hits > 1) return `Ambiguous column ${text}. Qualify it with a table alias.`;
  return !hits && refs.every(source => source.fields.length) ? `${text} is not in the local schemas.` : undefined;
}

function planHints(tokens: Token[]): Diagnostic[] {
  const isLimited = tokens.some(token => /^limit$/i.test(token.text));
  return tokens.slice(1).flatMap((next, i): Diagnostic[] => {
    const { text, from } = tokens[i];
    const message = planHint(`${text} ${next.text}`.toLowerCase(), isLimited);
    return message ? [{ from, to: next.to, severity: "info", source: "Spark plan hints", message }] : [];
  });
}

function planHint(words: string, isLimited: boolean): string | undefined {
  if (words === "cross join") return "Cross join can multiply rows. Check the input sizes.";
  if (words === "order by" && !isLimited) return "Global sort can shuffle the full result. Use LIMIT for a top-N preview.";
}
