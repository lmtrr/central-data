import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { languageExtension } from "./languages";
import { sqlTables } from "./sqlCompletion";

const columns = new Map([
  ["sales", []],
  ["sales.orders", ["customer_id", "amount"]],
  ["sales.customers", ["CUSTOMER_ID", "name"]],
  ["archive.orders", ["old_id"]],
]);
const relations = ["sales.orders", "sales.customers", "archive.orders"];

async function suggest(sql: string) {
  const pos = sql.indexOf("|");
  const state = EditorState.create({
    doc: sql.replace("|", ""),
    extensions: [await languageExtension("spark.sql"), sqlTables(["daily_view"], columns, [], relations)],
  });
  const sources = state.languageDataAt<CompletionSource>("autocomplete", pos);
  const answers = await Promise.all(sources.map(source => source(new CompletionContext(state, pos, false))));
  return answers.flatMap(answer => answer?.options.filter(o => (o.boost ?? 0) > 0).map(o => ({ ...o, from: answer.from, to: answer.to ?? pos })) ?? []);
}

it("offers full paths and temporary views after FROM but not database names", async () => {
  const options = await suggest("%spark.sql\nSELECT * FROM |");
  expect(options.map(o => o.label)).toEqual([...relations, "daily_view"]);
  expect(options[0].apply).toBe("`sales`.`orders`");
});

it("replaces only the partial table after a quoted namespace", async () => {
  const sql = "SELECT * FROM t JOIN `Sales`.cu|";
  const options = await suggest(sql);
  expect(options.map(o => o.label)).toEqual(["orders", "customers"]);
  expect(options[1]).toMatchObject({ from: sql.indexOf("cu"), apply: "`customers`" });
});

it("resolves aliases before FROM and isolates statements with the same alias", async () => {
  const options = await suggest("SELECT * FROM archive.orders o; SELECT O.am| FROM `sales`.`orders` AS o");
  expect(options.map(o => o.label)).toEqual(["customer_id", "amount"]);
});

it.each([
  ["SELECT * FROM sales.cu|stomers", "customers", "SELECT * FROM sales.`customers`"],
  ["SELECT o.am|ount FROM sales.orders o", "amount", "SELECT o.`amount` FROM sales.orders o"],
])("replaces the whole identifier in %s", async (sql, label, expected) => {
  const item = (await suggest(sql)).find(o => o.label === label)!;
  const doc = sql.replace("|", "");
  expect(doc.slice(0, item.from) + item.apply + doc.slice(item.to)).toBe(expected);
});

it("offers shared column names on the current join without guessing table relationships", async () => {
  const options = await suggest("SELECT * FROM sales.orders o JOIN sales.customers AS c ON |");
  expect(options).toMatchObject([{ label: "o.customer_id = c.CUSTOMER_ID",
    apply: "o.`customer_id` = c.`CUSTOMER_ID`", detail: "Same column name" }]);
});

it.each([
  "SELECT * FROM sales.orders o JOIN archive.orders a ON |",
  "SELECT * FROM sales.orders o JOIN sales.customers o ON |",
  "SELECT * FROM sales.orders o JOIN sales.customers c ON o.customer_id = c.customer_id WHERE |",
  "SELECT * FROM sales.orders o JOIN sales.customers c ON 'x|y'",
  "SELECT * FROM sales.orders o JOIN sales.customers c ON -- comment|",
  "SELECT * FROM sales.orders o JOIN (SELECT * FROM sales.customers) c ON |",
  "SELECT * FROM orders o JOIN sales.customers c ON |",
  "SELECT * FROM sales.orders o JOIN sales.customers c ON |o.customer_id = c.CUSTOMER_ID",
  "SELECT * FROM sales.orders o JOIN sales.customers c ON o.customer_id = c.CUSTOMER_ID JOIN unknown u ON |",
])("does not infer a join for %s", async sql => {
  expect((await suggest(sql)).filter(o => o.detail === "Same column name")).toEqual([]);
});
