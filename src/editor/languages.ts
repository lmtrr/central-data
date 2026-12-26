import { indentUnit, StreamLanguage } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { languageFor } from "../zeppelin/languages";

const PYTHON_INDENT = "    ";

const LOADERS: Record<string, () => Promise<Extension>> = {
  python: async () => [(await import("@codemirror/lang-python")).python(), indentUnit.of(PYTHON_INDENT)],
  sql: async () => {
    const [{ sql }, { SparkSQL }] = await Promise.all([import("@codemirror/lang-sql"), import("./sparkSql")]);
    return sql({ dialect: SparkSQL, upperCaseKeywords: true });
  },
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  scala: async () => StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).scala),
  shell: async () => StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell),
};

const loaded = new Map<string, Promise<Extension>>();

export function languageExtension(interpreter: string | null): Promise<Extension> {
  const name = languageFor(interpreter);
  const load = LOADERS[name];
  if (!load) return Promise.resolve([]);
  let extension = loaded.get(name);
  if (!extension) {
    extension = load();
    loaded.set(name, extension);
  }
  return extension;
}
