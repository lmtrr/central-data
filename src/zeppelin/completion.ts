import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import type { ZeppelinCompletion } from "./live";
import { languageFor } from "./helpers";
import { writtenInterpreter, type ResultInterpreter } from "./interpreters";
import type { ZeppelinParagraph } from "./types";

const IDENTIFIER = /[\p{ID_Continue}$]*/u;
const COMPLETE_IDENTIFIER = /^[\p{ID_Continue}$]*$/u;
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

type Language = "python" | "scala";
const NUMERIC = /^(?:byte|short|integer|int|long|float|double|decimal\(\d+,\s*\d+\))$/;
const MAX_PRECISION = 38;
const SUM_PRECISION_GROWTH = 10;
const AVG_DIGIT_GROWTH = 4;
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

function fieldType(field: Field) {
  return field.detail?.split(": ")[1] ?? "";
}

function typedField(label: string, type: string): Field {
  return { label, detail: `result: ${type}`, type: "property" };
}

function splitArgs(text: string) {
  if (!text.trim()) return [];
  const args: string[] = [];
  const stack: string[] = [];
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\") return;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "(" || c === "[") stack.push(c === "(" ? ")" : "]");
    else if (c === ")" || c === "]") {
      if (stack.pop() !== c) return;
    } else if (c === "," && !stack.length) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || stack.length) return;
  args.push(text.slice(start).trim());
  return args;
}

function quotedName(text: string) {
  return text.match(/^(["'])([\w$]+)\1$/)?.[2];
}

function columnName(text: string, language: Language, source?: string) {
  const reference = text.match(language === "python" ? /^(\w+)\[\s*(.*?)\s*\]$/ : /^(\w+)\(\s*(.*?)\s*\)$/);
  if (reference && reference[1] === source) return quotedName(reference[2]);
  if (language === "scala" && text.startsWith("$")) return quotedName(text.slice(1));
  const call = text.match(/^(col|column|F\.col|F\.column)\(\s*(.*?)\s*\)$/);
  if (language === "scala" && call?.[1].startsWith("F.")) return;
  return quotedName(call?.[2] ?? text);
}

function literalType(text: string, language: Language) {
  if (/^("[^"]*"|'[^']*')$/.test(text)) return "string";
  if ((language === "python" ? /^(True|False)$/ : /^(true|false)$/).test(text)) return "boolean";
  if (/^-?\d+\.\d+$/.test(text)) return "double";
  if (/^-?\d+$/.test(text) && Number(text) >= INT_MIN && Number(text) <= INT_MAX) return "integer";
  if (language === "scala" && /^-?\d+[Ll]$/.test(text)) return "long";
}

function castType(text: string) {
  const type = text.toLowerCase().replace(/,\s*/, ",");
  const decimal = type.match(/^decimal\((\d+),(\d+)\)$/);
  if (decimal && (+decimal[1] > MAX_PRECISION || +decimal[1] < 1 || +decimal[2] > +decimal[1])) return;
  if (type === "int") return "integer";
  if (type === "bigint") return "long";
  if (NUMERIC.test(type) || /^(string|boolean|date|timestamp|binary)$/.test(type)) return type;
}

function projection(text: string, fields: Map<string, Field>, language: Language, source: string, target?: string) {
  const alias = text.match(/\.(alias|as)\(\s*(["'])([\w$]+)\2\s*\)$/);
  if (language === "python" && alias?.[1] === "as") return;
  if (alias) text = text.slice(0, alias.index);
  const cast = text.match(/\.cast\(\s*(["'])([\w(), ]+)\1\s*\)$/);
  if (cast) text = text.slice(0, cast.index);
  const literal = text.match(/^(F\.)?lit\(\s*(.*?)\s*\)$/);
  const name = columnName(text, language, source);
  const label = target ?? alias?.[3] ?? name;
  if (!label) return;
  if (literal && (!literal[1] || language === "python")) {
    const type = literalType(literal[2], language);
    if (!type) return;
    if (!cast) return typedField(label, type);
  } else {
    if (!name || (quotedName(text) && (alias || cast || target))) return;
    const field = fields.get(name);
    if (!field) return;
    if (!cast) return { ...field, label };
  }
  const type = castType(cast[2]);
  if (type) return typedField(label, type);
}

function sqlProjection(text: string, fields: Map<string, Field>) {
  const match = text.match(/^(["'])\s*(?:([\w$]+)|cast\(\s*([\w$]+)\s+as\s+(\w+(?:\(\d+,\s*\d+\))?)\s*\))(?:\s+as\s+([\w$]+))?\s*\1$/i);
  if (!match) return;
  const [, , plain, cast, type, alias] = match;
  const field = fields.get(plain ?? cast);
  if (!field) return;
  const label = alias ?? field.label;
  if (!type) return { ...field, label };
  const result = castType(type);
  if (result) return typedField(label, result);
}

function joinFields(left: Field[], frames: Map<string, Field[]>, args: string[], language: Language) {
  const [other, rawKeys, rawHow] = args;
  const right = frames.get(other);
  if (!right || !rawKeys || args.length > 3) return;
  const on = language === "python" ? rawKeys.replace(/^on\s*=\s*/, "") : rawKeys;
  const how = language === "python" ? rawHow?.replace(/^how\s*=\s*/, "") : rawHow;
  if (how !== undefined && !/^(inner|left|left_outer|leftouter)$/.test(quotedName(how) ?? "")) return;
  const list = on.match(language === "python" ? /^\[([\s\S]*)\]$/ : /^Seq\(([\s\S]*)\)$/);
  const keys = (list ? splitArgs(list[1]) : [on])?.map(quotedName);
  if (!keys?.length || !keys.every(key => key !== undefined) || new Set(keys).size !== keys.length) return;
  const leftKeys = new Map(uniqueFields(left).map(field => [field.label, field]));
  const rightKeys = new Set(uniqueFields(right).map(field => field.label));
  const fields = keys.map(key => rightKeys.has(key) ? leftKeys.get(key) : undefined);
  if (!fields.every(field => field !== undefined)) return;
  return [...fields, ...[...left, ...right].filter(field => !keys.includes(field.label))];
}

function aggregate(method: string, arg: string, fields: Map<string, Field>, language: Language) {
  const call = method === "agg" && arg.match(/^(F\.)?(sum|avg|mean|min|max|count)\(\s*(.*?)\s*\)\.(alias|as)\(\s*(["'])([\w$]+)\5\s*\)$/);
  if (method === "agg" && !call) return;
  if (call && (language === "scala" ? call[1] : call[4] === "as")) return;
  const operation = call ? call[2] : method;
  const input = call ? call[3] : arg;
  const name = call ? columnName(input, language) : quotedName(input);
  const field = name && fields.get(name);
  const label = call ? call[6] : `${operation === "mean" ? "avg" : operation}(${name})`;
  if (operation === "count" && (field || /^(["'])\*\1$/.test(input))) return typedField(label, "long");
  if (!field) return;
  const type = fieldType(field);
  if (!NUMERIC.test(type)) return;
  if (operation === "min" || operation === "max") return typedField(label, type);
  const decimal = type.match(/^decimal\((\d+),\s*(\d+)\)$/);
  if (decimal) {
    const precision = Math.min(MAX_PRECISION, +decimal[1] + (operation === "sum" ? SUM_PRECISION_GROWTH : AVG_DIGIT_GROWTH));
    const scale = Math.min(MAX_PRECISION, +decimal[2] + (operation === "sum" ? 0 : AVG_DIGIT_GROWTH));
    return typedField(label, `decimal(${precision},${scale})`);
  }
  return typedField(label, operation === "sum" && !/^(float|double)$/.test(type) ? "long" : "double");
}

const PRESERVING_SUFFIX = /\.(?:(?:filter|where|orderBy|sort)\([^()]+\)|limit\(\s*\d+\s*\)|(?:distinct|dropDuplicates|cache|persist)\(\s*\))$/;

function derivedFields(expression: string, frames: Map<string, Field[]>, language: Language) {
  while (PRESERVING_SUFFIX.test(expression)) expression = expression.replace(PRESERVING_SUFFIX, "");
  if (frames.has(expression)) return frames.get(expression);
  const alias = expression.match(/^(\w+)\.alias\(["']\w+["']\)$/);
  if (alias) return frames.get(alias[1]);
  const transform = expression.match(/^(\w+)\.(select|selectExpr|drop|withColumnRenamed|withColumn|join|groupBy)\(([\s\S]*?)\)(?:\.(count|sum|avg|mean|min|max|agg)\(([\s\S]*)\))?$/);
  if (!transform) return;
  const [, name, operation, columns, method, inputs] = transform;
  const source = frames.get(name);
  const expressions = splitArgs(columns);
  if (!source || !expressions || (operation === "groupBy") !== Boolean(method)) return;
  if (operation === "join") return joinFields(source, frames, expressions, language);
  const available = new Map(uniqueFields(source).map(field => [field.label, field]));
  if (operation === "withColumn") {
    if (expressions.length !== 2) return;
    const target = quotedName(expressions[0]);
    if (!target) return;
    const replacement = projection(expressions[1], available, language, name, target);
    if (!replacement) return;
    if (!source.some(field => field.label === target)) return [...source, replacement];
    return source.map(field => field.label === target ? replacement : field);
  }
  if (operation === "select" || operation === "selectExpr" || method) {
    const fields = expressions.map(arg => operation === "selectExpr"
      ? sqlProjection(arg, available) : projection(arg, available, language, name));
    if (!fields.every(field => field !== undefined)) return;
    if (!method) return fields;
    const args = splitArgs(inputs);
    if (!args) return;
    if (method === "count") return args.length ? undefined : [...fields, typedField("count", "long")];
    const results = args.map(arg => aggregate(method, arg, available, language));
    if (results.length && results.every(field => field !== undefined)) return [...fields, ...results];
    return;
  }
  const args = expressions.map(quotedName);
  if (!args.every(arg => arg !== undefined)) return;
  if (operation === "drop") return source.filter(field => !args.includes(field.label));
  if (operation === "withColumnRenamed") {
    if (args.length !== 2) return;
    return source.map(field => field.label === args[0] ? { ...field, label: args[1] } : field);
  }
}

export function frameColumns(
  cells: ZeppelinParagraph[], language: Language, interpreter: ResultInterpreter = writtenInterpreter,
): CompletionSource {
  const frames = new Map<string, Field[]>();
  for (const cell of cells) {
    const kind = interpreter(cell);
    if (cell.status !== "FINISHED" || cell.results?.code === "ERROR" || languageFor(kind) !== language) continue;
    const code = (cell.text ?? "").replace(/^\s*%[\w.-]+\s+/, "").trim();
    const assignment = code.match(/^(?:(?:val|var)\s+)?(\w+)\s*=(?!=)\s*([\s\S]*)$/);
    if (assignment) {
      const [, target, expression] = assignment;
      const derived = derivedFields(expression.replace(/\s*;$/, ""), frames, language);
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
      options = options.filter(field => NUMERIC.test(fieldType(field)));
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
    return { from: word?.from ?? context.pos, options: candidates.map(toOption), validFor: COMPLETE_IDENTIFIER };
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
const SINGLE_TABLE = /^\s*(?:%[\w.-]+\s+)?select\s+\*\s+from\s+`?([\w.]+)`?(?:\s+limit\s+\d+)?\s*;?\s*$/i;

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
export function sqlCatalog(paragraphs: ZeppelinParagraph[], interpreter: ResultInterpreter = writtenInterpreter) {
  const sql = paragraphs.filter(p => p.status === "FINISHED" &&
    languageFor(interpreter(p)) === "sql");
  const columns = resultColumns(sql);
  const relations = new Set(columns.keys());
  const functions = new Set<string>();
  for (const p of sql) {
    const query = (p.text ?? "").replace(/^\s*%[\w.-]+\s+/, "").trim().replace(/;$/, "").trimEnd()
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
