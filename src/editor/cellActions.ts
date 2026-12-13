import { isolateHistory } from "@codemirror/commands";
import { forEachDiagnostic } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";
import { reportError, reportInfo } from "../status";
import { parseInterpreter } from "../zeppelin/helpers";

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

export function importSparkSymbol(view: EditorView, scala = false) {
  const { state } = view;
  if (state.readOnly) return false;
  const cursor = state.selection.main.head;
  const text = state.doc.toString();
  const first = /^\s*%[\w.]+[ \t]*\n/.exec(text)?.[0] ?? "";
  if ((parseInterpreter(text) && !first) || /^\s*from __future__ import/m.test(text)) return false;
  let statement: string | undefined;
  forEachDiagnostic(state, (d, from, to) => {
    if (from > cursor || cursor > to) return;
    const name = state.sliceDoc(from, to);
    if (scala && /not found:|not found\b|cannot find symbol/i.test(d.message)) statement = scalaImport(name);
    if (!scala && /is not defined|undefined variable/i.test(d.message)) statement = imports.get(name);
  });
  if (!statement || text.split("\n").some(line => line.trim() === statement)) {
    reportInfo("Place the cursor on an undefined Spark function, type or alias.");
    return true;
  }
  view.dispatch({
    changes: { from: first.length, insert: `${statement}\n` },
    annotations: isolateHistory.of("full"),
  });
  return true;
}

export async function formatSparkSql(view: EditorView) {
  const doc = view.state.doc;
  const text = doc.toString();
  const directive = /^\s*%[\w.]+(?:\([^\n]*?\))?[ \t]*(?:\n|$)/.exec(text)?.[0] ?? "";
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
