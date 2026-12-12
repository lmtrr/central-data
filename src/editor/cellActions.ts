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

export function importSparkSymbol(view: EditorView) {
  const { state } = view;
  const cursor = state.selection.main.head;
  const text = state.doc.toString();
  const first = /^\s*%[\w.]+[ \t]*\n/.exec(text)?.[0] ?? "";
  if ((parseInterpreter(text) && !first) || /^\s*from __future__ import/m.test(text)) return false;
  let statement: string | undefined;
  forEachDiagnostic(state, (d, from, to) => {
    if (from > cursor || cursor > to || !/is not defined|undefined variable/i.test(d.message)) return;
    statement = imports.get(state.sliceDoc(from, to));
  });
  if (!statement || text.split("\n").includes(statement)) {
    reportInfo("Place the cursor on an undefined PySpark function, type or alias.");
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
