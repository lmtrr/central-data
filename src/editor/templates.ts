import { snippetCompletion, type CompletionSource } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { codeStart } from "../zeppelin/directive";
import { languageFor } from "../zeppelin/languages";
import { sparkLanguage, type InterpreterResolver } from "../zeppelin/interpreters";
import { setting, setSetting } from "../store";

function template(label: string, detail: string, code: string) {
  return snippetCompletion(code, { label, detail, type: "snippet", section: "Cell templates" });
}

const sql = [
  template("zselect", "Preview rows", "SELECT ${1:*}\nFROM ${2:table_name}\nLIMIT ${3:20}${0}"),
  template("zgroup", "Count by key", "SELECT ${1:key}, COUNT(*) AS row_count\nFROM ${2:table_name}\nGROUP BY ${1:key}${0}"),
  template("zcte", "Common table expression", "WITH ${1:source} AS (\n\tSELECT * FROM ${2:table_name}\n)\nSELECT * FROM ${1:source}\nLIMIT ${3:20}${0}"),
];

function frames(scala: boolean) {
  const prefix = scala ? "val " : "";
  return [
    template("zread", "Read a Spark table", prefix + '${1:df} = spark.table("${2:database.table}")${0}'),
    template("zshow", "Preview a DataFrame", '${1:df}.show(${2:20}, ' + (scala ? "false" : "False") + ')${0}'),
    template("zgroup", "Count by key", prefix + '${1:counts} = ${2:df}.groupBy("${3:key}").count()${0}'),
    template("zview", "Register a temporary view", '${1:df}.createOrReplaceTempView("${2:view_name}")${0}'),
  ];
}

const sparkTemplates = { python: frames(false), scala: frames(true) };

function templatesFor(interpreter: string | null) {
  const language = sparkLanguage(interpreter);
  if (language) return sparkTemplates[language];
  return languageFor(interpreter) === "sql" ? sql : undefined;
}

export type CustomTemplate = { language: string; label: string; code: string };
const KEY = "zeppelin.templates";
export const customTemplates = () => setting<CustomTemplate[]>(KEY, []);
export const saveTemplates = (items: CustomTemplate[]) => setSetting(KEY, items);
export function reserved(language: string, label: string) {
  return templatesFor(language)?.some(t => t.label === label);
}

export function cellTemplates(resolve: InterpreterResolver) {
  const autocomplete: CompletionSource = context => {
    const { state, pos } = context;
    if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
    const line = state.doc.lineAt(pos);
    const word = context.matchBefore(/z[a-z]*$/);
    if (!word || line.to !== pos) return null;
    const prefix = state.sliceDoc(line.from, word.from);
    const isAfterDirective = line.number === 1 && /\s$/.test(prefix) && codeStart(prefix) === prefix.length;
    if (prefix.trim() && !isAfterDirective) return null;
    let node = syntaxTree(state).resolveInner(pos, -1);
    for (;;) {
      if (/comment|string/i.test(node.name)) return null;
      if (!node.parent) break;
      node = node.parent;
    }
    const builtins = templatesFor(resolve(state.doc.toString()));
    if (!builtins) return null;
    const custom = customTemplates().filter(t => templatesFor(t.language) === builtins)
      .map(t => template(t.label, "My template", t.code));
    return { from: word.from, options: [...builtins, ...custom] };
  };
  return EditorState.languageData.of(() => [{ autocomplete }]);
}
