import type { CompletionSource } from "@codemirror/autocomplete";
import { codeOf } from "./directive";
import { languageFor } from "./languages";
import { type ResultInterpreter, writtenInterpreter } from "./interpreters";
import type { ZeppelinParagraph } from "./types";
import {
  derivedFields, type Field, fieldType, type Language, NUMERIC, schemaFields, uniqueFields,
} from "./frameFields";

export function frameColumns(
  cells: ZeppelinParagraph[], language: Language, interpreter: ResultInterpreter = writtenInterpreter,
): CompletionSource {
  const frames = new Map<string, Field[]>();
  for (const cell of cells) {
    const kind = interpreter(cell);
    if (cell.status !== "FINISHED" || cell.results?.code === "ERROR" || languageFor(kind) !== language) continue;
    const code = codeOf(cell.text);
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
