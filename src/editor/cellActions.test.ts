// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { setDiagnostics } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { formatSparkSql, importSparkSymbol } from "./cellActions";
import { baseExtensions, cellActions, languageExtension } from "./kit";
import { refactor } from "./refactor";
import { parseInterpreter } from "../zeppelin/directive";
import { interpreterResolver, type InterpreterResolver } from "../zeppelin/interpreters";

const GROUPS = [
  { id: "spark3", name: "spark3", interpreters: ["spark", "sql", "pyspark"] },
  { id: "python", name: "python", interpreters: ["python"] },
  { id: "hive", name: "hive", interpreters: ["sql"] },
];

let view: EditorView;
function editor(doc: string) {
  view = new EditorView({ doc, parent: document.body, extensions: baseExtensions });
  return view;
}
afterEach(() => view.destroy());

function shortcut(doc: string, key: string, missing: string[] = [], resolve: InterpreterResolver = parseInterpreter) {
  view = new EditorView({ doc, parent: document.body, extensions: [cellActions(resolve), baseExtensions] });
  view.dispatch(setDiagnostics(view.state, missing.map(name => ({
    from: doc.lastIndexOf(name), to: doc.lastIndexOf(name) + name.length,
    message: doc.startsWith("%spark\n") ? `not found: value ${name}` : "Undefined variable", severity: "error",
  }))));
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true, bubbles: true }));
  return view.state.doc.toString();
}

it.each([
  ["%spark.pyspark", "from pyspark.sql.functions import lit", "from pyspark.sql.functions import col"],
  ["%spark", "import org.apache.spark.sql.functions.lit", "import org.apache.spark.sql.functions.col"],
])("organizes only the leading Spark import block in %s and supports undo", (directive, last, first) => {
  const rest = "\n\nrun()\n" + last;
  const doc = `${directive}\n${last}\n${first}\n${last}${rest}`;
  expect(shortcut(doc, "o")).toBe(`${directive}\n${first}\n${last}${rest}`);
  undo(view);
  expect(view.state.doc.toString()).toBe(doc);
});

it.each([
  "%spark.pyspark\nfrom pyspark.sql import Row as X\nfrom pyspark.sql import Window as X",
  "%spark.sql\nselect 1",
  "%spark\nimport org.apache.spark.sql.functions._\nimport org.apache.spark.sql.Row",
  "%spark.pyspark\ns = '''\nfrom pyspark.sql import Window\nfrom pyspark.sql import Row\n'''",
])("does not reorganize unsafe or unsupported blocks: %s", doc => {
  expect(shortcut(doc, "o")).toBe(doc);
});

it("adds missing PySpark imports together after the directive and future imports", () => {
  const header = "%spark.pyspark(conf=x)\n# setup\nfrom __future__ import annotations\n";
  const code = "F.col('x')\nwhen(flag, lit(1))\nunknown()";
  const doc = header + code;
  expect(shortcut(doc, "i", ["F", "when", "lit", "unknown"])).toBe(
    header + "from pyspark.sql import functions as F\nfrom pyspark.sql.functions import lit\nfrom pyspark.sql.functions import when\n" + code);
  undo(view);
  expect(view.state.doc.toString()).toBe(doc);
});

it("adds missing Scala names once and skips existing imports", () => {
  const doc = "%spark\nimport org.apache.spark.sql.Row\nRow(col(\"id\"), lit(1))";
  expect(shortcut(doc, "i", ["Row", "col", "lit", "lit"])).toBe(
    '%spark\nimport org.apache.spark.sql.functions.col\nimport org.apache.spark.sql.functions.lit\nimport org.apache.spark.sql.Row\nRow(col("id"), lit(1))');
});

it("does not add an import below code that follows the interpreter options", () => {
  const doc = "%spark.pyspark(a=1) print(col(x))\nlit(1)";
  expect(shortcut(doc, "i", ["lit"])).toBe(doc);
});

it("does not import a name reported on a member access", () => {
  const doc = "%pyspark\nother.col('x')";
  expect(shortcut(doc, "i", ["col"])).toBe(doc);
});

it.each([["pyspark", ""], ["spark", "val "]])("extracts and selects both names for %s", (language, prefix) => {
  const doc = `%${language}\n    print(value + 1)`;
  editor(doc);
  view.dispatch({ selection: { anchor: doc.indexOf("value"), head: doc.length - 1 } });
  refactor(view, language, false);
  expect(view.state.doc.toString()).toBe(`%${language}\n    ${prefix}value2 = value + 1\n    print(value2)`);
  expect(view.state.selection.ranges).toHaveLength(2);
  undo(view);
  expect(view.state.doc.toString()).toBe(doc);
});

it.each([
  ["a chain in Python", "pyspark", "df2 = (df\n    .where(a > 1)\n    .count())", "a > 1", "value = a > 1\ndf2 = (df\n    .where(value)\n    .count())"],
  ["an elif in Python", "pyspark", "def f():\n    if a:\n        b()\n    elif c > 1:\n        d()", "c > 1",
    "def f():\n    value = c > 1\n    if a:\n        b()\n    elif value:\n        d()"],
  ["a chain in Scala", "spark", "val n = df\n  .agg(\n    sum(a),\n    max(b))\n  .count()", "max(b)",
    "val value = max(b)\nval n = df\n  .agg(\n    sum(a),\n    value)\n  .count()"],
  ["a block in Scala", "spark", "xs.map { x =>\n  x + 1\n}", "x + 1", "xs.map { x =>\n  val value = x + 1\n  value\n}"],
])("puts an extracted variable above the statement: %s", async (_case, interpreter, code, selected, expected) => {
  const doc = `%${interpreter}\n${code}`;
  view = new EditorView({ doc, parent: document.body, extensions: [baseExtensions, await languageExtension(interpreter)],
    selection: { anchor: doc.indexOf(selected), head: doc.indexOf(selected) + selected.length } });
  refactor(view, interpreter, false);
  expect(view.state.doc.toString()).toBe(`%${interpreter}\n${expected}`);
  expect(view.state.selection.ranges.map((range) => view.state.sliceDoc(range.from, range.to))).toEqual(["value", "value"]);
});

it("puts an extracted variable above the statement at the end of a long cell", async () => {
  const start = "%pyspark\n" + "print(1)\n".repeat(1000);
  const doc = `${start}df2 = (df\n    .where(a > 1))`;
  view = new EditorView({ doc, parent: document.body, extensions: [baseExtensions, await languageExtension("pyspark")],
    selection: { anchor: doc.indexOf("a > 1"), head: doc.length - 2 } });
  refactor(view, "pyspark", false);
  expect(view.state.sliceDoc(start.length)).toBe("value = a > 1\ndf2 = (df\n    .where(value))");
});

it.each([["python", "if True:\n  a()\n  b()"], ["scala", "if (true) {\n  a()\n  b()\n}"]])("wraps lines for %s", (language, expected) => {
  editor("a()\nb()\nc()");
  view.dispatch({ selection: { anchor: 0, head: 8 } });
  refactor(view, language, true);
  expect(view.state.doc.toString()).toBe(expected + "\nc()");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to).toLowerCase()).toBe("true");
});

it("leaves the interpreter directive untouched", () => {
  editor("%spark\nfoo()");
  view.dispatch({ selection: { anchor: 0, head: 6 } });
  refactor(view, "spark", false);
  refactor(view, "spark", true);
  expect(view.state.doc.toString()).toBe("%spark\nfoo()");
});

it("uses the current directive for the extract shortcut", () => {
  const doc = "%spark\nprint(42)";
  view = new EditorView({ doc, parent: document.body, extensions: [cellActions(text => parseInterpreter(text) ?? "sql"), baseExtensions],
    selection: { anchor: doc.indexOf("42"), head: doc.length - 1 } });
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, altKey: true, bubbles: true }));
  expect(view.state.doc.toString()).toBe("%spark\nval value = 42\nprint(value)");
});

it("formats Spark SQL without changing the directive or quoted values and supports undo", async () => {
  const source = "%spark.sql\nselect 'lower case' as name from db.t\n";
  await formatSparkSql(editor(source));
  expect(view.state.doc.toString()).toMatch(/^%spark.sql\nSELECT\s+'lower case' AS name\s+FROM\s+db.t\n$/);
  undo(view);
  expect(view.state.doc.toString()).toBe(source);
});

it("does not overwrite an edit made during formatter loading", async () => {
  const pending = formatSparkSql(editor("select 1"));
  view.dispatch({ changes: { from: 8, insert: "2" } });
  await pending;
  expect(view.state.doc.toString()).toBe("select 12");
});

it.each([["StructType", "types"], ["when", "functions"]])("imports %s from its Spark module", (name, module) => {
  editor(`${name}()`);
  view.dispatch(setDiagnostics(view.state, [{ from: 0, to: name.length, message: "Undefined variable", severity: "error" }]));
  importSparkSymbol(view);
  expect(view.state.doc.toString()).toBe(`from pyspark.sql.${module} import ${name}\n${name}()`);
});

it.each([["Window", "expressions.Window"], ["col", "functions.col"], ["Row", "Row"]])("imports Scala %s after the directive", (name, path) => {
  const doc = `%spark\n${name}`;
  editor(doc);
  view.dispatch({ selection: { anchor: doc.length } });
  view.dispatch(setDiagnostics(view.state, [{ from: doc.indexOf(name), to: doc.length, message: `not found: value ${name}`, severity: "error" }]));
  importSparkSymbol(view, true);
  expect(view.state.doc.toString()).toBe(`%spark\nimport org.apache.spark.sql.${path}\n${name}`);
  undo(view);
  expect(view.state.doc.toString()).toBe(doc);
});

it("inserts a PySpark import after the interpreter only for an undefined name at the cursor", () => {
  const text = "%spark.pyspark\nF.col('x')";
  editor(text);
  const from = text.indexOf("F.");
  view.dispatch(setDiagnostics(view.state, [{ from, to: from + 1, message: '"F" is not defined', severity: "error" }]));
  importSparkSymbol(view);
  expect(view.state.doc.toString()).toBe(text);
  view.dispatch({ selection: { anchor: from } });
  importSparkSymbol(view);
  expect(view.state.doc.toString()).toBe("%spark.pyspark\nfrom pyspark.sql import functions as F\nF.col('x')");
});

it.each([
  ["%python\na()", "spark3", "%python\nif True:\n  a()"],
  ["%pyspark\na()", "spark3", "%pyspark\nif True:\n  a()"],
  ["%spark3\na()", "hive", "%spark3\nif (true) {\n  a()\n}"],
])("wraps the code of %j when the interpreter groups are known", (doc, group, expected) => {
  view = new EditorView({ doc, parent: document.body, selection: { anchor: doc.length },
    extensions: [cellActions(interpreterResolver(group, GROUPS)), baseExtensions] });
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "t", ctrlKey: true, altKey: true, bubbles: true }));
  expect(view.state.doc.toString()).toBe(expected);
});

it.each([
  ["%spark3.pyspark", "%spark3.pyspark\nfrom pyspark.sql.functions import col\ncol('x')"],
  ["%python", "%python\ncol('x')"],
])("adds a Spark import only in a Spark group: %s", (directive, expected) => {
  expect(shortcut(`${directive}\ncol('x')`, "i", ["col"], interpreterResolver("hive", GROUPS))).toBe(expected);
});

it.each(["spark3", "hive"])("formats the SQL of the group %s", async group => {
  shortcut("%sql\nselect 1", "l", [], interpreterResolver(group, GROUPS));
  await vi.waitFor(() => expect(view.state.doc.toString()).toMatch(/^%sql\nSELECT\s+1$/));
});

it.each([
  ["keeps the letters of a column name that is also a word of SQL",
    "select x as type, comment, data, user from t order by x nulls first",
    "SELECT x AS type, comment, data, user FROM t ORDER BY x NULLS FIRST"],
  ["keeps the letters of the time window and of a function",
    "select window.start, window, offset, transform(xs, x -> x + 1) from t", "SELECT window.start, window, offset, transform(xs, x -> x + 1) FROM t"],
  ["keeps the pipe operator", "from t |> where a > 1 |> select a", "FROM t |> WHERE a > 1 |> SELECT a"],
  ["accepts a cast with colons and a struct type",
    "select a::string, cast(b as struct<x:int,y:date>) from t", "SELECT a::string, cast(b AS struct < x:int, y:date >) FROM t"],
])("%s when it formats Spark SQL", async (_rule, source, expected) => {
  await formatSparkSql(editor(`%spark.sql\n${source}`));
  expect(view.state.doc.toString().replace(/\s+/g, " ")).toBe(`%spark.sql ${expected}`);
});
