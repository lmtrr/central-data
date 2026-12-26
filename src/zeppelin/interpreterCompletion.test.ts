import { describe, expect, it } from "vitest";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { interpreterCompletion } from "./interpreterCompletion";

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

  it("replaces a complete name with letters that are not ASCII", async () => {
    const text = "số_lư";
    const source = interpreterCompletion(async () => [{ name: "số_lượng", value: "số_lượng", meta: "" }]);
    const result = await source(new CompletionContext(EditorState.create({ doc: text }), text.length, true));
    expect(result?.from).toBe(0);
    expect(result?.validFor).toSatisfy((pattern: RegExp) => pattern.test("số_lượ"));
  });

  it("does not ask the interpreter while the user types", async () => {
    let asked = false;
    const source = interpreterCompletion(async () => { asked = true; return []; });
    expect(await source(new CompletionContext(state, doc.length, false))).toBeNull();
    expect(asked).toBe(false);
  });
});
