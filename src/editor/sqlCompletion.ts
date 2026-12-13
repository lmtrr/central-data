import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";
import { schemaCompletionSource } from "@codemirror/lang-sql";
import { syntaxTree } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { SparkSQL } from "./sparkSql";
import { quote } from "../zeppelin/catalog";

const normalize = (s: string) => s.replace(/`([\w$]+)`/g, "$1").toLowerCase();
const path = /^[\w$]+(?:\.[\w$]+)*$/;
type Token = { name: string; text: string; from: number; to: number };
type Source = { ref: string; fields: string[] };

function statement({ state, pos }: CompletionContext) {
  const tree = syntaxTree(state);
  const at = tree.resolveInner(pos, -1);
  if (/Comment|String/.test(at.name)) return;
  const node = tree.topNode.childBefore(pos);
  if (node?.name !== "Statement" || (node.to < pos && state.sliceDoc(node.to, pos).trim())) return;
  const tokens: Token[] = [];
  for (let part = node.firstChild; part; part = part.nextSibling) {
    if (part.name.endsWith("Comment")) continue;
    if (part.name === "Parens" && part.from < pos && pos < part.to) return;
    const text = state.sliceDoc(part.from, part.to).trim();
    if (part.name === "Keyword" && /^(union|except|intersect|with)$/i.test(text)) return;
    tokens.push({ name: part.name, text, from: part.from, to: part.to });
  }
  return tokens;
}

function sources(tokens: Token[], schema: Map<string, string[]>) {
  const found: Source[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!/^(from|join)$/i.test(tokens[i].text)) continue;
    const table = tokens[i + 1];
    if (!table?.name.endsWith("Identifier") || !path.test(normalize(table.text))) return [];
    const alias = tokens[i + (/^as$/i.test(tokens[i + 2]?.text) ? 3 : 2)];
    const ref = alias?.name === "Identifier" || alias?.name === "QuotedIdentifier" ? alias.text : table.text;
    if (found.some(s => normalize(s.ref) === normalize(ref))) return [];
    found.push({ ref, fields: schema.get(normalize(table.text)) ?? [] });
  }
  return found;
}

function joinOptions(left: Source[], right: Source): Completion[] {
  const keys = new Map(right.fields.map(name => [name.toLowerCase(), name]));
  return left.flatMap(source => source.fields.flatMap(field => {
    const other = keys.get(field.toLowerCase());
    if (!other) return [];
    return [{
      label: `${source.ref}.${field} = ${right.ref}.${other}`,
      apply: `${source.ref}.${quote(field)} = ${right.ref}.${quote(other)}`,
      type: "property", detail: "Same column name", boost: 50,
    }];
  }));
}

export function sqlTables(tables: string[], columns: Map<string, string[]>, functions: string[] = [],
  relations: Iterable<string> = columns.keys()): Extension {
  const schema = Object.fromEntries(columns);
  for (const name of tables) schema[name] ??= [];
  const options = functions.map(label => ({ label, type: "function" }));
  const fallback = schemaCompletionSource({ dialect: SparkSQL, schema, tables: options });
  const fields = new Map([...columns].map(([key, names]) => [normalize(key), names]));
  const names = [...new Set([...relations, ...tables])].filter(name => path.test(name));
  const autocomplete: CompletionSource = context => {
    const tokens = statement(context);
    if (!tokens) return fallback(context);
    const { pos, state } = context;
    const prefix = context.matchBefore(/(?:(?:`[\w$]+`|[\w$]+)\.)*[\w$]*$/);
    const from = prefix?.from ?? pos;
    const before = tokens.filter(t => t.to <= from);
    const last = before.at(-1);
    const keyword = last?.name === "Keyword" ? last.text.toLowerCase() : "";
    const typed = prefix?.text ?? "";
    const dot = typed.lastIndexOf(".") + 1;
    const to = pos + (state.sliceDoc(pos, state.doc.lineAt(pos).to).match(/^[\w$]+/)?.[0].length ?? 0);
    if ((keyword === "from" || keyword === "join") && last && from > last.to && !state.sliceDoc(last.to, from).trim()) {
      const parent = normalize(typed.slice(0, dot));
      const candidates = names.filter(name => name.toLowerCase().startsWith(parent)).map(name => {
        const label = name.slice(parent.length);
        return { label, apply: label.split(".").map(quote).join("."), type: "class", detail: "Table or view", boost: 40 };
      });
      if (candidates.length) return { from: from + dot, to, options: candidates };
    }
    if (dot) {
      const ref = normalize(typed.slice(0, dot - 1));
      const source = sources(tokens, fields).find(s => normalize(s.ref) === ref);
      if (source?.fields.length) return { from: from + dot, to, options: source.fields.map(label => ({
        label, apply: quote(label), type: "property", detail: source.ref, boost: 40,
      })) };
    }
    const next = tokens.find(t => t.to > pos);
    const emptyCondition = !next || /^(;|where|group|order|limit|join|inner|left|right|full|having)$/i.test(next.text);
    if (keyword === "on" && !dot && emptyCondition && last && !state.sliceDoc(last.to, from).trim() && from > last.to) {
      const joined = sources(before, fields);
      const right = joined.pop();
      const matches = right && joinOptions(joined, right);
      if (matches?.length) return { from, options: matches };
    }
    return fallback(context);
  };
  return SparkSQL.language.data.of({ autocomplete });
}
