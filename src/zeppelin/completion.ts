import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import type { ZeppelinCompletion } from "./live";
import { languageFor, parseInterpreter } from "./helpers";
import type { ZeppelinParagraph } from "./types";

const IDENTIFIER = /[\w$]*/;
// Below the answers of a language server, which has more detail.
const INTERPRETER_BOOST = -1;

type Field = Completion & { children?: Field[] };

function schemaFields(name: string, text: string) {
  const fields: Field[] = [];
  const stack: Field[] = [];
  for (const match of text.matchAll(/^[ \t]*((?:\|    )*)\|-- ([\w$]+): (.+?) \(nullable = (?:true|false)\)\s*$/gm)) {
    const depth = match[1].length / "|    ".length;
    const field: Field = { label: match[2], detail: `${name}: ${match[3]}`, type: "property" };
    if (match[3] === "struct") field.children = [];
    if (depth === 0) fields.push(field);
    else stack[depth - 1]?.children?.push(field);
    stack.length = depth;
    stack.push(field);
  }
  return fields;
}

function uniqueFields(fields: Field[]) {
  const counts = new Map<string, number>();
  for (const { label } of fields) counts.set(label, (counts.get(label) ?? 0) + 1);
  return fields.filter(field => counts.get(field.label) === 1);
}

function project(fields: Field[], names: string[]) {
  const available = new Map(uniqueFields(fields).map(field => [field.label, field]));
  const projection = names.map(name => available.get(name));
  if (projection.every(field => field !== undefined)) return projection;
}

const PRESERVING_SUFFIX = /\.(?:(?:filter|where|orderBy|sort)\([^()]+\)|limit\(\s*\d+\s*\)|(?:distinct|dropDuplicates|cache|persist)\(\s*\))$/;

function derivedFields(expression: string, frames: Map<string, Field[]>) {
  while (PRESERVING_SUFFIX.test(expression)) expression = expression.replace(PRESERVING_SUFFIX, "");
  if (frames.has(expression)) return frames.get(expression);
  const alias = expression.match(/^(\w+)\.alias\(["']\w+["']\)$/);
  if (alias) return frames.get(alias[1]);
  const join = expression.match(/^(\w+)\.join\(\s*(\w+)\s*,\s*["'](\w+)["']\s*\)$/);
  if (join) {
    const left = frames.get(join[1]);
    const right = frames.get(join[2]);
    if (!left || !right || !project(left, [join[3]]) || !project(right, [join[3]])) return;
    return [...left, ...right.filter(f => f.label !== join[3])];
  }
  const transform = expression.match(/^(\w+)\.(select|drop|withColumnRenamed|groupBy)\(([^()]*)\)(\.count\(\))?$/);
  if (!transform) return;
  const [, name, operation, columns, count] = transform;
  const source = frames.get(name);
  if (!source || (operation === "groupBy") !== Boolean(count)) return;
  const args = columns.trim() ? columns.split(",").map(arg => arg.trim().match(/^(["'])([\w$]+)\1$/)?.[2]) : [];
  if (!args.every(arg => arg !== undefined)) return;
  if (operation === "drop") return source.filter(field => !args.includes(field.label));
  if (operation === "withColumnRenamed") {
    if (args.length !== 2) return;
    return source.map(field => field.label === args[0] ? { ...field, label: args[1] } : field);
  }
  const fields = project(source, args);
  if (fields && count) fields.push({ label: "count", detail: "group: long", type: "property" });
  return fields;
}

export function frameColumns(cells: ZeppelinParagraph[], language: "python" | "scala"): CompletionSource {
  const frames = new Map<string, Field[]>();
  for (const cell of cells) {
    const kind = parseInterpreter(cell.text);
    if (cell.status !== "FINISHED" || cell.results?.code === "ERROR" || languageFor(kind) !== language) continue;
    const code = (cell.text ?? "").replace(/^\s*%[\w.]+\s+/, "").trim();
    const assignment = code.match(/^(?:(?:val|var)\s+)?(\w+)\s*=(?!=)\s*([\s\S]*)$/);
    if (assignment) {
      const [, target, expression] = assignment;
      const derived = derivedFields(expression.replace(/\s*;$/, ""), frames);
      if (derived) frames.set(target, derived.map(f => ({ ...f, detail: f.detail?.replace(/^[^:]+:/, `${target}:`) })));
      else frames.delete(target);
      continue;
    }
    const name = code.match(/^(\w+)\.printSchema\(\)\s*;?$/)?.[1];
    if (!name) continue;
    const text = cell.results?.msg?.filter(m => m.type === "TEXT").map(m => m.data).join("\n") ?? "";
    frames.set(name, schemaFields(name, text));
  }
  return context => {
    const match = context.matchBefore(/\b\w+\.(?:select|drop|groupBy|orderBy|sort|groupBy\([^()]*\)\.(?:sum|avg|mean|min|max))\(\s*(?:(?:"[\w$.]+"|'[\w$.]+')\s*,\s*)*["'][\w$.]*$/);
    if (!match) return null;
    let options = frames.get(match.text.split(".")[0]);
    const path = match.text.split(/["']/).at(-1)!.split(".");
    const fragment = path.pop()!;
    for (const segment of path) {
      if (!options) return null;
      options = uniqueFields(options).find(field => field.label === segment)?.children;
    }
    if (!options) return null;
    options = uniqueFields(options);
    if (match.text.includes(").")) {
      options = options.filter(field => /: (?:byte|short|integer|int|long|float|double|decimal\(\d+,\s*\d+\))$/.test(field.detail ?? ""));
    }
    if (!options?.length) return null;
    return { from: context.pos - fragment.length, options };
  };
}

const TYPE_BY_META: Record<string, string> = {
  keyword: "keyword", function: "function", method: "method", table: "class", view: "class",
  column: "property", schema: "namespace", database: "namespace", variable: "variable",
};

function toOption(candidate: ZeppelinCompletion): Completion {
  const meta = candidate.meta?.trim() ?? "";
  return {
    label: candidate.name,
    apply: candidate.value || candidate.name,
    detail: meta || undefined,
    type: TYPE_BY_META[meta.toLowerCase()] ?? "variable",
    boost: INTERPRETER_BOOST,
  };
}

/**
 * Completion from the interpreter that runs the paragraph. It knows the values and the tables that exist now.
 * It answers only an explicit request, because a request can start an interpreter that does not run.
 */
export function interpreterCompletion(
  complete: (buffer: string, cursor: number) => Promise<ZeppelinCompletion[]>,
): CompletionSource {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (!context.explicit) return null;
    const word = context.matchBefore(IDENTIFIER);
    const candidates = await complete(context.state.doc.toString(), context.pos).catch(() => []);
    if (context.aborted || candidates.length === 0) return null;
    return { from: word?.from ?? context.pos, options: candidates.map(toOption), validFor: /^[\w$]*$/ };
  };
}

const VIEW_PATTERNS = [
  /\.create(?:OrReplace)?(?:Global)?TempView\(\s*["']([\w.]+)["']/g,
  /\.registerTempTable\(\s*["']([\w.]+)["']/g,
  /\bcreate\s+(?:or\s+replace\s+)?(?:global\s+)?(?:temp(?:orary)?\s+)?(?:view|table)\s+(?:if\s+not\s+exists\s+)?`?([\w.]+)`?/gi,
];

/** The views and the tables that the paragraphs of a note make. */
export function tablesMadeIn(texts: string[]): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    for (const pattern of VIEW_PATTERNS) {
      for (const match of text.matchAll(pattern)) names.add(match[1]);
    }
  }
  return [...names].sort();
}

// A projection or a join can give a column a different name or a different source.
const SINGLE_TABLE = /^\s*(?:%[\w.]+\s+)?select\s+\*\s+from\s+`?([\w.]+)`?(?:\s+limit\s+\d+)?\s*;?\s*$/i;

export function resultColumns(paragraphs: ZeppelinParagraph[]): Map<string, string[]> {
  const columns = new Map<string, string[]>();
  for (const paragraph of paragraphs) {
    const table = SINGLE_TABLE.exec(paragraph.text ?? "")?.[1];
    if (!table || paragraph.status !== "FINISHED") continue;
    const data = paragraph.results?.msg?.find(msg => msg.type === "TABLE")?.data;
    if (!data) continue;
    const header = data.split("\n", 1)[0].trim();
    if (header) columns.set(table, header.split("\t"));
  }
  return columns;
}

const OBJECT_NAME = /^[\w$]+(?:\.[\w$]+)*$/;
const SHOW = /^show\s+(catalogs|databases|schemas|tables|views|functions)(?:\s+(?:in|from)\s+([\w$.]+))?$/i;
const DESCRIBE = /^(?:desc(?:ribe)?(?:\s+table)?|show\s+columns\s+(?:in|from))\s+([\w$.]+)$/i;

/** Reuse metadata the user has already requested. Never run SQL to populate a menu. */
export function sqlCatalog(paragraphs: ZeppelinParagraph[], defaultInterpreter?: string | null) {
  const sql = paragraphs.filter(p => p.status === "FINISHED" &&
    languageFor(parseInterpreter(p.text) ?? defaultInterpreter) === "sql");
  const columns = resultColumns(sql);
  const relations = new Set(columns.keys());
  const functions = new Set<string>();
  for (const p of sql) {
    const query = (p.text ?? "").replace(/^\s*%[\w.]+\s+/, "").trim().replace(/;$/, "").trimEnd()
      .replace(/`([\w$]+)`/g, "$1");
    const show = SHOW.exec(query);
    const describe = DESCRIBE.exec(query);
    if (!show && !describe) continue;
    const data = p.results?.msg?.find(msg => msg.type === "TABLE")?.data;
    if (!data) continue;
    const [header, ...lines] = data.trimEnd().split(/\r?\n/);
    const fields = header.toLowerCase().split("\t");
    const index = fields.findIndex(field => field === "tablename" || field === "viewname");
    const type = show?.[1].toLowerCase();
    const names = new Set<string>();
    for (const line of lines) {
      if (line.startsWith("#")) break;
      const row = line.split("\t");
      const name = row[0]?.trim();
      if (describe) {
        if (OBJECT_NAME.test(name)) names.add(name);
        continue;
      }
      if (type === "functions") {
        if (OBJECT_NAME.test(name)) functions.add(name);
        continue;
      }
      const table = index < 0 ? name : row[index];
      const temporary = row[fields.indexOf("istemporary")]?.toLowerCase() === "true";
      const db = temporary ? undefined : show?.[2] ?? (index > 0 ? name : undefined);
      const key = db ? `${db}.${table}` : table;
      if (table && OBJECT_NAME.test(key)) {
        if (!columns.has(key)) columns.set(key, []);
        if (type === "tables" || type === "views") relations.add(key);
      }
    }
    if (describe && names.size) {
      columns.set(describe[1], [...names]);
      relations.add(describe[1]);
    }
  }
  return { columns, functions: [...functions], relations };
}
