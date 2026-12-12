// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { setDiagnostics } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { formatSparkSql, importSparkSymbol } from "./cellActions";
import { baseExtensions } from "./kit";

let view: EditorView;
function editor(doc: string) {
  view = new EditorView({ doc, parent: document.body, extensions: baseExtensions });
  return view;
}
afterEach(() => view.destroy());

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
