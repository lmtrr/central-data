import { describe, expect, it } from "vitest";
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { languageExtension } from "../editor/languages";
import { sqlTables } from "../editor/sqlCompletion";
import { interpreterCompletion, resultColumns, tablesMadeIn } from "./completion";

describe("interpreter completion", () => {
  const doc = "%spark\nspark.cre";
  const state = EditorState.create({ doc });

  it("sends the paragraph text and the cursor, and replaces the word before the cursor", async () => {
    const calls: [string, number][] = [];
    const source = interpreterCompletion(async (buffer, cursor) => {
      calls.push([buffer, cursor]);
      return [{ name: "createDataFrame", value: "createDataFrame", meta: "method" }];
    });
    const result = await source(new CompletionContext(state, doc.length, true));
    expect(calls).toEqual([[doc, doc.length]]);
    expect(result).toMatchObject({
      from: doc.length - "cre".length,
      options: [{ label: "createDataFrame", apply: "createDataFrame", detail: "method", type: "method" }],
    });
  });

  it("does not ask the interpreter while the user types", async () => {
    let asked = false;
    const source = interpreterCompletion(async () => { asked = true; return []; });
    expect(await source(new CompletionContext(state, doc.length, false))).toBeNull();
    expect(asked).toBe(false);
  });
});

describe("tables made in a note", () => {
  it("offers the columns from a full table result under a qualified SQL name", async () => {
    const result = { status: "FINISHED", results: { msg: [{ type: "TABLE", data: "id\tprice\n1\t20" }] } };
    const columns = resultColumns([
      { id: "a", text: "%sql\nSELECT * FROM db.sales LIMIT 5", ...result },
      { id: "b", text: "%sql\nSELECT * FROM x JOIN y ON x.id=y.id", ...result },
    ]);
    expect([...columns.keys()]).toEqual(["db.sales"]);
    const doc = "%sql\nSELECT db.sales.";
    const state = EditorState.create({ doc, extensions: [await languageExtension("sql"), sqlTables([], columns)] });
    const sources = state.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const answers = await Promise.all(sources.map(source => source(new CompletionContext(state, doc.length, true))));
    expect(answers.flatMap(answer => answer?.options.map(option => option.label) ?? [])).toContain("price");
  });

  it("finds the temp views of the DataFrame API and the views and tables of SQL", () => {
    expect(tablesMadeIn([
      '%spark\ndf.createOrReplaceTempView("nums")\nother.createGlobalTempView(\'g\')',
      "%sql\nCREATE OR REPLACE TEMPORARY VIEW big AS SELECT 1;\ncreate table if not exists db.t (a int)",
      "%pyspark\ndf.registerTempTable('old')",
    ])).toEqual(["big", "db.t", "g", "nums", "old"]);
  });
});
