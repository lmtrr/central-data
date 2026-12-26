import { isolateHistory } from "@codemirror/commands";
import { forEachDiagnostic } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";
import { reportError, reportInfo } from "../status";
import { parseInterpreter } from "../zeppelin/directive";

const imports = new Map([
  ["F", "from pyspark.sql import functions as F"],
  ["T", "from pyspark.sql import types as T"],
  ["Window", "from pyspark.sql import Window"],
  ["Row", "from pyspark.sql import Row"],
  ["col", "from pyspark.sql.functions import col"],
  ["lit", "from pyspark.sql.functions import lit"],
]);
for (const name of ["when", "concat", "concat_ws", "explode", "broadcast", "coalesce", "regexp_replace", "to_date", "to_timestamp", "row_number", "rank", "dense_rank", "countDistinct", "collect_list", "collect_set"]) {
  imports.set(name, `from pyspark.sql.functions import ${name}`);
}
for (const name of ["StructType", "StructField", "ArrayType", "MapType", "StringType", "IntegerType", "LongType", "BooleanType", "DoubleType", "TimestampType", "DateType", "DecimalType"]) {
  imports.set(name, `from pyspark.sql.types import ${name}`);
}

function scalaImport(name: string) {
  if (name === "Window") return "import org.apache.spark.sql.expressions.Window";
  if (["Row", "DataFrame", "Dataset", "Column", "SparkSession"].includes(name)) return `import org.apache.spark.sql.${name}`;
  const python = imports.get(name);
  if (python?.includes(".functions import")) return `import org.apache.spark.sql.functions.${name}`;
  if (python?.includes(".types import")) return `import org.apache.spark.sql.types.${name}`;
}

function importStart(text: string, scala: boolean) {
  let offset = /^\s*%[\w.-]+(?:\([^\n]*\))?[ \t]*\n/.exec(text)?.[0].length ?? 0;
  if (parseInterpreter(text) && !offset) return;
  for (const line of text.slice(offset).split("\n")) {
    const value = line.trim();
    if (value && !value.startsWith(scala ? "//" : "#") &&
      (scala || !/^from __future__ import \w+(?:,\s*\w+)*$/.test(line))) break;
    offset += line.length + 1;
  }
  if (offset >= text.length) return;
  if (!scala && (/^\s*from __future__ import/m.test(text.slice(offset)) || /^[rRuU]?['"]/.test(text.slice(offset)))) return;
  return offset;
}

export function organizeSparkImports(view: EditorView, scala: boolean) {
  if (view.state.readOnly) return false;
  const text = view.state.doc.toString();
  const from = importStart(text, scala);
  if (from === undefined) return false;
  const names = new Map<string, string>();
  const block: string[] = [];
  for (const line of text.slice(from).split("\n")) {
    if (!/^(?:import|from)\s/.test(line)) break;
    const match = scala ? /^import org\.apache\.spark\.sql\.(?:\w+\.)*([a-zA-Z]\w*)$/.exec(line)
      : /^from pyspark\.sql(?:\.\w+)* import (\w+)(?: as (\w+))?$/.exec(line);
    if (!match) return false;
    const name = match[2] ?? match[1];
    if (names.has(name) && names.get(name) !== line) return false;
    names.set(name, line);
    block.push(line);
  }
  const before = block.join("\n");
  const insert = [...names.values()].sort().join("\n");
  if (before !== insert) view.dispatch({
    changes: { from, to: from + before.length, insert }, annotations: isolateHistory.of("full"),
  });
  return true;
}

export function importSparkSymbol(view: EditorView, scala = false, all = false) {
  const { state } = view;
  if (state.readOnly) return false;
  const cursor = state.selection.main.head;
  const text = state.doc.toString();
  const start = importStart(text, scala);
  if (start === undefined) return false;
  const existing = new Set(text.split("\n").map(line => line.trim()));
  const statements = new Set<string>();
  forEachDiagnostic(state, (d, from, to) => {
    if (!all && (from > cursor || cursor > to)) return;
    if (from < start || text[from - 1] === ".") return;
    const name = state.sliceDoc(from, to);
    let statement: string | undefined;
    if (scala && /not found:|not found\b|cannot find symbol/i.test(d.message)) statement = scalaImport(name);
    if (!scala && /is not defined|undefined variable/i.test(d.message)) statement = imports.get(name);
    if (statement && !existing.has(statement)) statements.add(statement);
  });
  if (!statements.size) {
    reportInfo(all ? "No missing Spark imports found." : "Place the cursor on an undefined Spark function, type or alias.");
    return true;
  }
  view.dispatch({
    changes: { from: start, insert: [...statements].sort().join("\n") + "\n" },
    annotations: isolateHistory.of("full"),
  });
  return true;
}

export async function formatSparkSql(view: EditorView) {
  const doc = view.state.doc;
  const text = doc.toString();
  const directive = /^\s*%[\w.-]+(?:\([^\n]*?\))?[ \t]*(?:\n|$)/.exec(text)?.[0] ?? "";
  if (parseInterpreter(text) && !directive) return reportInfo("Put the interpreter directive on its own line first.");
  const sql = text.slice(directive.length);
  if (!sql.trim()) return;
  if (/\$\{/.test(sql)) return reportInfo("Formatting skipped. This cell contains a Zeppelin form.");
  try {
    const { formatDialect, spark } = await import("sql-formatter");
    if (view.state.doc !== doc || !view.dom.isConnected) return;
    const formatted = formatDialect(sql, { dialect: spark, keywordCase: "upper" }) + (sql.endsWith("\n") ? "\n" : "");
    if (formatted === sql) return;
    view.dispatch({
      changes: { from: directive.length, to: doc.length, insert: formatted },
      annotations: isolateHistory.of("full"),
    });
  } catch (error) { reportError(error); }
}
