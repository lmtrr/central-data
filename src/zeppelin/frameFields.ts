import type { Completion } from "@codemirror/autocomplete";

export type Field = Completion & { children?: Field[] };

const PLAIN_NAME = /^[\w$]+$/;

export function schemaFields(name: string, text: string) {
  const fields: Field[] = [];
  const stack: Field[] = [];
  for (const match of text.matchAll(/^[ \t]*((?:\|    )*)\|-- (.+): ([^:]+) \(nullable = (?:true|false)\)\s*$/gm)) {
    const depth = match[1].length / "|    ".length;
    const field: Field = { label: match[2], detail: `${name}: ${match[3]}`, type: "property" };
    if (match[3] === "struct") field.children = [];
    // A column with a different name must be written with backticks. It stays on the path, because it can have fields.
    if (PLAIN_NAME.test(field.label)) (depth === 0 ? fields : stack[depth - 1]?.children)?.push(field);
    stack.length = depth;
    stack.push(field);
  }
  return fields;
}

export function uniqueFields(fields: Field[]) {
  const counts = new Map<string, number>();
  for (const { label } of fields) counts.set(label, (counts.get(label) ?? 0) + 1);
  return fields.filter(field => counts.get(field.label) === 1);
}

export type Language = "python" | "scala";
export const NUMERIC = /^(?:byte|short|integer|int|long|float|double|decimal\(\d+,\s*\d+\))$/;
const MAX_PRECISION = 38;
const SUM_PRECISION_GROWTH = 10;
const AVG_DIGIT_GROWTH = 4;
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

export function fieldType(field: Field) {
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

export function derivedFields(expression: string, frames: Map<string, Field[]>, language: Language) {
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
