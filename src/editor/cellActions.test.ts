// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { setDiagnostics } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { formatSparkSql, importSparkSymbol } from "./cellActions";
import { baseExtensions, cellActions } from "./kit";
import { refactor } from "./refactor";
import { parseInterpreter } from "../zeppelin/helpers";

let view: EditorView;
function editor(doc: string) {
  view = new EditorView({ doc, parent: document.body, extensions: baseExtensions });
  return view;
}
afterEach(() => view.destroy());

function shortcut(doc: string, key: string, missing: string[] = []) {
  view = new EditorView({ doc, parent: document.body, extensions: [cellActions(parseInterpreter), baseExtensions] });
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
