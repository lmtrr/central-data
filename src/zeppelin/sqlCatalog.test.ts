import { describe, expect, it } from "vitest";
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { languageExtension } from "../editor/languages";
import { sqlTables } from "../editor/sqlCompletion";
import { resultColumns, sqlCatalog, tablesMadeIn } from "./sqlCatalog";
import { parsedState } from "../test-editor";

describe("tables made in a note", () => {
  const metadata = (text: string, data: string) => ({
    id: text, text, status: "FINISHED", results: { msg: [{ type: "TABLE", data }] },
  });

  it("learns schema and function names only from successful SQL metadata results", () => {
    const catalog = sqlCatalog([
      metadata("%sql SHOW DATABASES", "namespace\nanalytics"),
      metadata("%spark.sql\nSHOW TABLES IN db", "namespace\ttableName\tisTemporary\ndb\torders\tfalse\n\tlocal_view\ttrue\n"),
      metadata("%sql SHOW FUNCTIONS", "function\nmy_udf\n+"),
      metadata("%md SHOW DATABASES", "namespace\nwrong"),
      { ...metadata("%sql SHOW DATABASES", "namespace\nstale"), status: "ERROR" },
    ]);
    expect([...catalog.columns.keys()]).toEqual(["analytics", "db.orders", "local_view"]);
    expect(catalog.functions).toEqual(["my_udf"]);
  });

  it.each([
    ["SHOW VIEWS", "namespace\tviewName\tisTemporary\ndb\torders\tfalse", "db.orders"],
    ["SHOW TABLES FROM hive.db;", "tableName\norders", "hive.db.orders"],
    ["DESC orders", "col_name\tdata_type\nid\tint", "orders"],
    ["DESCRIBE TABLE `db`.`orders`", "col_name\tdata_type\nid\tint", "db.orders"],
    ["SHOW COLUMNS IN orders", "col_name\nid", "orders"],
    ["SELECT * FROM `orders`;", "id\n1", "orders"],
  ])("knows a table from the answer of %s", (query, data, table) => {
    expect([...sqlCatalog([metadata(`%sql ${query}`, data)]).relations]).toEqual([table]);
  });

  it.each([
    ["SHOW DATABASES", "namespace\ndb"],
    ["SHOW TABLES", "namespace\ttableName\tisTemporary\ndb\tbad-name\tfalse"],
    ["SELECT * FROM orders WHERE id = 1", "id\n1"],
    ["DESCRIBE orders", ""],
  ])("knows no table from the answer of %s", (query, data) => {
    expect([...sqlCatalog([metadata(`%sql ${query}`, data)]).relations]).toEqual([]);
  });

  it("reads the result of a cell that has interpreter options", () => {
    const { columns } = sqlCatalog([
      metadata("%spark.sql(limit=10)\nDESCRIBE db.orders", "col_name\tdata_type\namount\tdouble"),
      metadata('%spark.sql(title="a) b") SELECT * FROM people', "id\tname\n1\tx"),
    ]);
    expect([...columns]).toEqual([["people", ["id", "name"]], ["db.orders", ["amount"]]]);
  });

  it("completes an alias using DESCRIBE and stops at the partition metadata", async () => {
    const catalog = sqlCatalog([
      metadata("DESCRIBE db.orders;", "col_name\tdata_type\namount\tdouble\n# Partition Information\nextra\tint"),
    ], () => "sql");
    const doc = "%sql\nSELECT o.am FROM db.orders AS o";
    const pos = doc.indexOf(" FROM");
    const state = parsedState(doc, [await languageExtension("sql"), sqlTables([], catalog.columns)]);
    const sources = state.languageDataAt<CompletionSource>("autocomplete", pos);
    const answers = await Promise.all(sources.map(source => source(new CompletionContext(state, pos, true))));
    const labels = answers.flatMap(answer => answer?.options.map(option => option.label) ?? []);
    expect(labels).toContain("amount");
    expect(labels).not.toContain("extra");
  });

  it("completes an alias when a long text is between the cursor and FROM", async () => {
    const catalog = sqlCatalog([metadata("DESCRIBE db.orders;", "col_name\tdata_type\namount\tdouble")], () => "sql");
    const doc = `%sql\nSELECT o.am\n${"-- a note about the column\n".repeat(3000)}FROM db.orders AS o`;
    const pos = doc.indexOf("\n--");
    const state = parsedState(doc, [await languageExtension("sql"), sqlTables([], catalog.columns)]);
    const sources = state.languageDataAt<CompletionSource>("autocomplete", pos);
    const answers = await Promise.all(sources.map(source => source(new CompletionContext(state, pos, true))));
    expect(answers.flatMap(answer => answer?.options.map(option => option.label) ?? [])).toContain("amount");
  });

  it("offers the columns from a full table result under a qualified SQL name", async () => {
    const result = { status: "FINISHED", results: { msg: [{ type: "TABLE", data: "id\tprice\n1\t20" }] } };
    const columns = resultColumns([
      { id: "a", text: "%sql\nSELECT * FROM db.sales LIMIT 5", ...result },
      { id: "b", text: "%sql\nSELECT * FROM x JOIN y ON x.id=y.id", ...result },
    ]);
    expect([...columns.keys()]).toEqual(["db.sales"]);
    const doc = "%sql\nSELECT db.sales.";
    const state = parsedState(doc, [await languageExtension("sql"), sqlTables([], columns)]);
    const sources = state.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const answers = await Promise.all(sources.map(source => source(new CompletionContext(state, doc.length, true))));
    expect(answers.flatMap(answer => answer?.options.map(option => option.label) ?? [])).toContain("price");
  });

  it("finds the temp views of the DataFrame API and the views and tables of SQL", () => {
    expect(tablesMadeIn([
      '%spark\ndf.createOrReplaceTempView("nums")\nother.createGlobalTempView(\'g\')',
      "%sql\nCREATE OR REPLACE TEMPORARY VIEW big AS SELECT 1;\ncreate table if not exists db.t (a int)",
      "%pyspark\ndf.registerTempTable('old')",
      "%sql\nCREATE EXTERNAL TABLE `db`.`raw` (a int); CREATE TABLE `one` (a int)",
      '%pyspark\ndf.write.mode("overwrite").saveAsTable("db.saved")',
    ])).toEqual(["big", "db.raw", "db.saved", "db.t", "g", "nums", "old", "one"]);
  });
});
