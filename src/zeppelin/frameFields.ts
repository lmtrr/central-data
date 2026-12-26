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

const CLOSING: Record<string, string> = { "(": ")", "[": "]" };

/** Gives undefined for a text that the app cannot split with certainty. */
function splitArgs(text: string) {
  if (!text.trim()) return [];
  const args: string[] = [];
  const stack: string[] = [];
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote && c === "\\") return;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c in CLOSING) stack.push(CLOSING[c]);
    else if ((c === ")" || c === "]") && stack.pop() !== c) return;
    else if (c === "," && !stack.length) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || stack.length) return;
  args.push(text.slice(start).trim());
  return args;
}

/** Gives undefined when one of the values is not known. */
function allKnown<T>(values: (T | undefined)[] | undefined): T[] | undefined {
  return values?.every(value => value !== undefined) ? values : undefined;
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

function literalType(call: string, language: Language) {
  const [, module, text] = /^(F\.)?lit\(\s*(.*?)\s*\)$/.exec(call) ?? [];
  if (text === undefined || (module && language !== "python")) return;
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

type Frame = { name: string; fields: Field[]; unique: Map<string, Field> };

/** `target` is the name of the new column of withColumn. */
function projection(text: string, frame: Frame, language: Language, target?: string): Field | undefined {
  const alias = /\.(alias|as)\(\s*(["'])([\w$]+)\2\s*\)$/.exec(text);
  if (language === "python" && alias?.[1] === "as") return;
  const unnamed = text.slice(0, alias?.index);
  const cast = /\.cast\(\s*(["'])([\w(), ]+)\1\s*\)$/.exec(unnamed);
  const value = unnamed.slice(0, cast?.index);
  const name = columnName(value, language, frame.name);
  const label = target ?? alias?.[3] ?? name;
  if (!label) return;
  const literal = literalType(value, language);
  // A name in quotes is a text there, and not a column.
  const isText = quotedName(value) && (alias || cast || target);
  const field = literal ? typedField(label, literal) : frame.unique.get(isText ? "" : name ?? "");
  if (!field) return;
  if (!cast) return { ...field, label };
  const type = castType(cast[2]);
  return type ? typedField(label, type) : undefined;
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
  const keys = allKnown((list ? splitArgs(list[1]) : [on])?.map(quotedName));
  if (!keys?.length || new Set(keys).size !== keys.length) return;
  const leftKeys = new Map(uniqueFields(left).map(field => [field.label, field]));
  const rightKeys = new Set(uniqueFields(right).map(field => field.label));
  const fields = allKnown(keys.map(key => rightKeys.has(key) ? leftKeys.get(key) : undefined));
  return fields && [...fields, ...[...left, ...right].filter(field => !keys.includes(field.label))];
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

const ALIAS = /^(\w+)\.alias\(["']\w+["']\)$/;
const TRANSFORM = /^(\w+)\.(select|selectExpr|drop|withColumnRenamed|withColumn|join|groupBy)\(([\s\S]*?)\)(?:\.(count|sum|avg|mean|min|max|agg)\(([\s\S]*)\))?$/;

function withColumn(frame: Frame, args: string[], language: Language): Field[] | undefined {
  const target = args.length === 2 ? quotedName(args[0]) : undefined;
  const added = target && projection(args[1], frame, language, target);
  if (!added) return;
  const isNew = !frame.fields.some(field => field.label === target);
  return isNew ? [...frame.fields, added] : frame.fields.map(field => field.label === target ? added : field);
}

function grouped(frame: Frame, keys: Field[], method: string, inputs: string, language: Language): Field[] | undefined {
  const args = splitArgs(inputs);
  if (method === "count") return args?.length === 0 ? [...keys, typedField("count", "long")] : undefined;
  const results = allKnown(args?.map(arg => aggregate(method, arg, frame.unique, language)));
  return results?.length ? [...keys, ...results] : undefined;
}

/** Gives the fields of a new data frame, or undefined when the app does not know them with certainty. */
export function derivedFields(expression: string, frames: Map<string, Field[]>, language: Language): Field[] | undefined {
  let chain = expression;
  while (PRESERVING_SUFFIX.test(chain)) chain = chain.replace(PRESERVING_SUFFIX, "");
  const same = frames.get(chain) ?? frames.get(ALIAS.exec(chain)?.[1] ?? "");
  const transform = TRANSFORM.exec(chain);
  if (same || !transform) return same;
  const [, name, operation, columns, method, inputs] = transform;
  const fields = frames.get(name);
  const args = splitArgs(columns);
  if (!fields || !args || (operation === "groupBy") !== Boolean(method)) return;
  const frame: Frame = { name, fields, unique: new Map(uniqueFields(fields).map(field => [field.label, field])) };
  const project = () => allKnown(args.map(arg => projection(arg, frame, language)));
  switch (operation) {
    case "join": return joinFields(fields, frames, args, language);
    case "withColumn": return withColumn(frame, args, language);
    case "select": return project();
    case "selectExpr": return allKnown(args.map(arg => sqlProjection(arg, frame.unique)));
    case "groupBy": {
      const keys = project();
      return keys && grouped(frame, keys, method, inputs, language);
    }
  }
  const names = allKnown(args.map(quotedName));
  if (operation === "drop") return names && fields.filter(field => !names.includes(field.label));
  if (names?.length !== 2) return;
  return fields.map(field => field.label === names[0] ? { ...field, label: names[1] } : field);
}
