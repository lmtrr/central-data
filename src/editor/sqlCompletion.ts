import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";
import { schemaCompletionSource } from "@codemirror/lang-sql";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { linter, type Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension } from "@codemirror/state";
import { SparkSQL } from "./sparkSql";
import { quote } from "../zeppelin/catalog";

const normalize = (s: string) => s.replace(/`([\w$]+)`/g, "$1").toLowerCase();
const path = /^[\w$]+(?:\.[\w$]+)*$/;
type Node = ReturnType<typeof syntaxTree>["topNode"];
type Token = { name: string; text: string; from: number; to: number; group?: Node; projection?: string[] };
type Source = { ref: string; fields: string[]; isFilter: boolean };

const PARSE_LIMIT_MS = 200;

// The editor parses a long or slow cell in parts. A part of the tree hides statements,
// and it hides the FROM clause after the cursor.
function parsedTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, PARSE_LIMIT_MS) ?? syntaxTree(state);
}

function statement({ state, pos }: CompletionContext, fields: Map<string, string[]>) {
  const tree = parsedTree(state);
  const at = tree.resolveInner(pos, -1);
  if (/Comment|String/.test(at.name)) return;
  const node = tree.topNode.childBefore(pos);
  if (node?.name !== "Statement" || (node.to < pos && state.sliceDoc(node.to, pos).trim())) return;
  return queryScope(state, node, pos, fields, new Map(), 0);
}

function simpleTokens(state: EditorState, node: Node, nested = false) {
  const tokens: Token[] = [];
  for (let part = node.firstChild; part; part = part.nextSibling) {
    if (part.name.endsWith("Comment")) continue;
    if (part.name === "(" || part.name === ")") continue;
    const text = state.sliceDoc(part.from, part.to).trim();
    if (!nested && part.name === "Keyword" && /^(union|except|intersect|with)$/i.test(text)) return;
    tokens.push({ name: part.name, text, from: part.from, to: part.to, group: part.name === "Parens" ? part : undefined });
  }
  return tokens;
}

type Scope = { tokens: Token[]; local: Map<string, string[]> };
const MAX_QUERY_DEPTH = 12;

function projected(scope: Scope | undefined, fields: Map<string, string[]>) {
  if (!scope) return [];
  const { tokens, local } = scope;
  const select = tokens.findIndex(t => /^select$/i.test(t.text));
  if (select < 0) return [];
  const refs = outputSources(tokens, fields, local);
  const output = new Set<string>();
  let item: Token[] = [];
  for (let i = select + 1; i <= tokens.length; i++) {
    const t = tokens[i];
    if (!t) {
      addItem();
      break;
    }
    if (/^(distinct|all)$/i.test(t.text) && !item.length) continue;
    if (!/^(,|from|;)$/i.test(t.text)) { item.push(t); continue; }
    addItem();
    if (t.text !== ",") break;
    item = [];
  }
  return [...output];

  function addItem() {
    const end = item.at(-1);
    if (end?.text === "*") {
      const ref = normalize(item.slice(0, -1).map(p => p.text).join("")).replace(/\.$/, "");
      for (const source of refs) if (!ref || normalize(source.ref) === ref) source.fields.forEach(f => output.add(f));
    } else if (end && (end.name.endsWith("Identifier") || /^(Keyword|Builtin|Type)$/.test(end.name)) &&
      (item.length === 1 || /^as$/i.test(item.at(-2)!.text) || (item.length === 2 && item[0].name.endsWith("Identifier")))) {
      const name = end.text.split(".").at(-1)!.replace(/^`|`$/g, "");
      if (name) output.add(name);
    }
  }
}

function queryScope(state: EditorState, node: Node, pos: number, fields: Map<string, string[]>,
  inherited: Map<string, string[]>, depth: number): Scope | undefined {
  if (depth > MAX_QUERY_DEPTH) return;
  const tokens = simpleTokens(state, node, true);
  if (!tokens) return;
  const local = new Map(inherited);
  const inner = (group: Node) => queryScope(state, group, pos, fields, local, depth + 1);
  const withIndex = tokens.findIndex(t => /^with$/i.test(t.text));
  let start = 0;
  if (withIndex >= 0) {
    start = withIndex + 1;
    for (;;) {
      const name = tokens[start];
      const group = tokens[start + 2]?.group;
      if (!name?.name.endsWith("Identifier") || !/^as$/i.test(tokens[start + 1]?.text) || !group) return;
      if (group.from < pos && pos < group.to) return inner(group);
      local.set(normalize(name.text), projected(inner(group), fields));
      start += 3;
      if (tokens[start]?.text !== ",") break;
      start++;
    }
  }
  // Set operations use the first branch for output names. Each branch has its own aliases.
  let end = tokens.length;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].name !== "Keyword" || !/^(union|except|intersect)$/i.test(tokens[i].text)) continue;
    if (pos <= tokens[i].to || (node.name === "Parens" && pos >= node.to)) {
      end = i;
      break;
    }
    start = i + 1;
  }
  const branch = tokens.slice(start, end);
  for (const token of branch) {
    if (!token.group) continue;
    const inside = token.from < pos && pos < token.to;
    if (!/^\(\s*(select|with)\b/i.test(token.text)) {
      if (inside) {
        for (let child: Node | null = token.group.resolveInner(pos, -1); child && child.from > token.from; child = child.parent) {
          if (child.name === "Parens" && /^\(\s*(select|with)\b/i.test(state.sliceDoc(child.from, child.to))) return inner(child);
        }
      }
      continue;
    }
    if (inside) return inner(token.group);
    token.projection = projected(inner(token.group), fields);
  }
  return { tokens: branch, local };
}

function checkSelect(tokens: Token[], fields: Map<string, string[]>, listed: ReadonlySet<string>,
  created: ReadonlySet<string>) {
  const diagnostics: Diagnostic[] = [];
  const report = (token: Token, message: string) => diagnostics.push({
    from: token.from, to: token.to, message, severity: "warning", source: "Local Spark schema",
  });
  const select = tokens.findIndex(t => /^select$/i.test(t.text));
  const from = tokens.findIndex(t => /^from$/i.test(t.text));
  if (select < 0 || from <= select || tokens.slice(from).some(t => /^(using|lateral|natural|,|pivot|unpivot)$/i.test(t.text))) return [];
  if (tokens.some(t => t.name === "Parens" && /\bselect\b/i.test(t.text))) return [];
  const refs = outputSources(tokens, fields);
  if (!refs.length) return [];
  for (let i = from; i < tokens.length; i++) {
    if (!/^(from|join)$/i.test(tokens[i].text)) continue;
    const table = tokens[i + 1];
    const id = normalize(table.text);
    // The name can have a form such as ${day}. Zeppelin puts a value there before it runs the query.
    if (!id.includes("$") && id.includes(".") && !fields.has(id) && !created.has(id) && listed.has(id.slice(0, id.lastIndexOf(".")))) {
      report(table, `${table.text} is not in the local table list. Refresh SHOW TABLES to check.`);
    }
  }
  const has = (s: Source, field: string) => s.fields.some(f => f.toLowerCase() === field);
  for (let i = select + 1; i < from; i++) {
    const token = tokens[i];
    if (!token.name.endsWith("Identifier") || !/^(select|distinct|,|all)$/i.test(tokens[i - 1].text)) continue;
    if (!/^(from|as|,)$/i.test(tokens[i + 1].text)) continue;
    const id = normalize(token.text);
    if (!path.test(id)) continue;
    const dot = id.lastIndexOf(".");
    const name = id.slice(dot + 1);
    if (dot < 0) {
      const hits = refs.filter(s => has(s, name));
      if (hits.length > 1) report(token, `Ambiguous column ${token.text}. Qualify it with a table alias.`);
      else if (!hits.length && refs.every(s => s.fields.length)) report(token, `${token.text} is not in the local schemas.`);
      continue;
    }
    const ref = id.slice(0, dot);
    const source = refs.find(s => normalize(s.ref) === ref || normalize(s.ref).endsWith("." + ref));
    if (source?.fields.length && !has(source, name)) report(token, `${name} is not in the local schema for ${source.ref}.`);
    if (!source && !ref.includes(".") && refs.every(s => s.fields.length && !has(s, ref))) {
      report(token, `Unknown alias ${ref} in this SELECT.`);
    }
  }
  return diagnostics;
}

/** The names of the tables and views that the statements of this cell create. */
function createdTables(statements: Token[][]) {
  const names = new Set<string>();
  for (const tokens of statements) {
    // The first statement of a cell can start with the name of its interpreter.
    const create = tokens.findIndex(token => /^create$/i.test(token.text));
    const name = tokens.slice(create + 1).find(token => token.name.endsWith("Identifier"));
    if (create >= 0 && name) names.add(normalize(name.text));
  }
  return names;
}

export function sqlDiagnostics(columns: Map<string, string[]>, listed: ReadonlySet<string>) {
  const fields = new Map([...columns].map(([key, names]) => [normalize(key), names]));
  return linter(({ state }) => {
    const warnings: Diagnostic[] = [];
    const statements = parsedTree(state).topNode.getChildren("Statement");
    const created = createdTables(statements.map(node => simpleTokens(state, node, true) ?? []));
    for (const node of statements) {
      const tokens = simpleTokens(state, node);
      if (!tokens) continue;
      warnings.push(...checkSelect(tokens, fields, listed, created));
      if (!tokens.some(t => /^select$/i.test(t.text))) continue;
      const limited = tokens.some(t => /^limit$/i.test(t.text));
      for (const [i, token] of tokens.entries()) {
        const next = tokens[i + 1];
        if (!next) break;
        const pair = `${token.text} ${next.text}`.toLowerCase();
        const message = pair === "cross join" ? "Cross join can multiply rows. Check the input sizes." :
          pair === "order by" && !limited ? "Global sort can shuffle the full result. Use LIMIT for a top-N preview." : "";
        if (message) warnings.push({ from: token.from, to: next.to, severity: "info", source: "Spark plan hints", message });
      }
    }
    return warnings;
  });
}

function sources(tokens: Token[], schema: Map<string, string[]>, local?: Map<string, string[]>) {
  const found: Source[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!/^(from|join)$/i.test(tokens[i].text)) continue;
    const table = tokens[i + 1];
    if (!table?.projection && (!table?.name.endsWith("Identifier") || !path.test(normalize(table.text)))) return [];
    const alias = tokens[i + (/^as$/i.test(tokens[i + 2]?.text) ? 3 : 2)];
    const ref = alias?.name === "Identifier" || alias?.name === "QuotedIdentifier" ? alias.text : table.text;
    if (found.some(s => normalize(s.ref) === normalize(ref))) return [];
    const key = normalize(table.text);
    const isFilter = /^(semi|anti)$/i.test(tokens[i - 1]?.text);
    found.push({ ref, fields: table.projection ?? local?.get(key) ?? schema.get(key) ?? [], isFilter });
  }
  return found;
}

/** The right side of a semi or anti join has no columns in the result. */
function outputSources(tokens: Token[], schema: Map<string, string[]>, local?: Map<string, string[]>) {
  return sources(tokens, schema, local).filter(source => !source.isFilter);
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
    const scope = statement(context, fields);
    if (!scope) return fallback(context);
    const { tokens, local } = scope;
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
      const available = local.size ? [...local.keys(), ...names.filter(n => !local.has(normalize(n)))] : names;
      const candidates = available.filter(name => name.toLowerCase().startsWith(parent)).map(name => {
        const label = name.slice(parent.length);
        return { label, apply: label.split(".").map(quote).join("."), type: "class", detail: "Table or view", boost: 40 };
      });
      if (candidates.length) return { from: from + dot, to, options: candidates };
    }
    if (dot) {
      const ref = normalize(typed.slice(0, dot - 1));
      const source = sources(tokens, fields, local).find(s => normalize(s.ref) === ref);
      if (source?.fields.length) return { from: from + dot, to, options: source.fields.map(label => ({
        label, apply: quote(label), type: "property", detail: source.ref, boost: 40,
      })) };
    }
    const next = tokens.find(t => t.to > pos);
    const emptyCondition = !next || /^(;|where|group|order|limit|join|inner|left|right|full|having)$/i.test(next.text);
    if (keyword === "on" && !dot && emptyCondition && last && !state.sliceDoc(last.to, from).trim() && from > last.to) {
      if (local.size || before.some(t => t.projection)) return null;
      const joined = sources(before, fields);
      const right = joined.pop();
      const matches = right && joinOptions(joined, right);
      if (matches?.length) return { from, options: matches };
    }
    return fallback(context);
  };
  return SparkSQL.language.data.of({ autocomplete });
}
