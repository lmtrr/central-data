import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";
import { schemaCompletionSource } from "@codemirror/lang-sql";
import type { EditorState, Extension } from "@codemirror/state";
import { quote } from "../zeppelin/catalog";
import { SparkSQL } from "./sparkSql";
import { type Fields, isTablePath, normalize, normalizedFields, scopeAt, type Source, sources, type Token } from "./sqlScope";

const NEXT_CLAUSE = /^(;|where|group|order|limit|join|inner|left|right|full|having)$/i;

/** The name at the cursor. The owner is the part to the last dot, and the completion replaces only the text after it. */
interface TypedName { start: number; owner: string; from: number; to: number }

function typedName(context: CompletionContext): TypedName {
  const { state, pos } = context;
  const prefix = context.matchBefore(/(?:(?:`[\w$]+`|[\w$]+)\.)*[\w$]*$/);
  const start = prefix?.from ?? pos;
  const text = prefix?.text ?? "";
  const owner = text.slice(0, text.lastIndexOf(".") + 1);
  const rest = /^[\w$]+/.exec(state.sliceDoc(pos, state.doc.lineAt(pos).to))?.[0] ?? "";
  return { start, owner, from: start + owner.length, to: pos + rest.length };
}

/** Gives the keyword directly before the name. */
function keywordBefore(state: EditorState, before: Token[], start: number): string {
  const last = before.at(-1);
  if (last?.name !== "Keyword" || start <= last.to || state.sliceDoc(last.to, start).trim()) return "";
  return last.text.toLowerCase();
}

function tableOptions(owner: string, local: Fields, names: string[]): Completion[] {
  const parent = normalize(owner);
  const available = [...local.keys(), ...names.filter(name => !local.has(normalize(name)))];
  return available.filter(name => name.toLowerCase().startsWith(parent)).map(name => {
    const label = name.slice(parent.length);
    return { label, apply: label.split(".").map(quote).join("."), type: "class", detail: "Table or view", boost: 40 };
  });
}

function columnOptions(owner: string, tables: Source[]): Completion[] {
  const ref = normalize(owner.slice(0, -1));
  const source = tables.find(table => normalize(table.ref) === ref);
  return (source?.fields ?? []).map(label => ({
    label, apply: quote(label), type: "property", detail: source?.ref, boost: 40,
  }));
}

/** Gives the conditions that compare a column of the last table with the same column of the tables before it. */
function joinOptions(tables: Source[]): Completion[] {
  const right = tables.at(-1);
  if (!right) return [];
  const keys = new Map(right.fields.map(name => [name.toLowerCase(), name]));
  return tables.slice(0, -1).flatMap(source => source.fields.flatMap(field => {
    const other = keys.get(field.toLowerCase());
    if (!other) return [];
    return [{
      label: `${source.ref}.${field} = ${right.ref}.${other}`,
      apply: `${source.ref}.${quote(field)} = ${right.ref}.${quote(other)}`,
      type: "property", detail: "Same column name", boost: 50,
    }];
  }));
}

export function sqlTables(tables: string[], columns: Fields, functions: string[] = [],
  relations: Iterable<string> = columns.keys()): Extension {
  const schema = Object.fromEntries(columns);
  for (const name of tables) schema[name] ??= [];
  const options = functions.map(label => ({ label, type: "function" }));
  const fallback = schemaCompletionSource({ dialect: SparkSQL, schema, tables: options });
  const fields = normalizedFields(columns);
  const names = [...new Set([...relations, ...tables])].filter(isTablePath);

  const autocomplete: CompletionSource = context => {
    const { pos, state } = context;
    const scope = scopeAt(state, pos, fields);
    if (!scope) return fallback(context);
    const { tokens, local } = scope;
    const { start, owner, from, to } = typedName(context);
    const before = tokens.filter(token => token.to <= start);
    const keyword = keywordBefore(state, before, start);
    if (keyword === "from" || keyword === "join") {
      const found = tableOptions(owner, local, names);
      if (found.length) return { from, to, options: found };
    }
    if (owner) {
      const found = columnOptions(owner, sources(tokens, fields, local));
      if (found.length) return { from, to, options: found };
    }
    const next = tokens.find(token => token.to > pos);
    if (keyword === "on" && !owner && (!next || NEXT_CLAUSE.test(next.text))) {
      if (local.size || before.some(token => token.projection)) return null;
      const found = joinOptions(sources(before, fields));
      if (found.length) return { from, options: found };
    }
    return fallback(context);
  };
  return SparkSQL.language.data.of({ autocomplete });
}
