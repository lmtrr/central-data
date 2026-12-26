import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { expect, it } from "vitest";
import { languageExtension } from "./languages";
import { sqlTables } from "./sqlCompletion";
import { parsedState } from "../test-editor";

const columns = new Map([
  ["sales", []],
  ["sales.orders", ["customer_id", "amount"]],
  ["sales.customers", ["CUSTOMER_ID", "name"]],
  ["archive.orders", ["old_id"]],
]);
const relations = ["sales.orders", "sales.customers", "archive.orders"];

async function suggest(sql: string) {
  const pos = sql.indexOf("|");
  const state = parsedState(sql.replace("|", ""), [await languageExtension("spark.sql"), sqlTables(["daily_view"], columns, [], relations)]);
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
  ["WITH a AS (SELECT amount AS total, customer_id FROM sales.orders) SELECT a.| FROM a", ["total", "customer_id"]],
  ["WITH a AS (SELECT * FROM sales.orders), b AS (SELECT a.* FROM a) SELECT x.| FROM b x", ["customer_id", "amount"]],
  ["SELECT q.| FROM (SELECT customer_id, sum(amount) AS total FROM sales.orders GROUP BY customer_id) q", ["customer_id", "total"]],
  ["SELECT orders.| FROM sales.orders", ["customer_id", "amount"]],
  ["SELECT q.| FROM (SELECT orders.* FROM sales.orders) q", ["customer_id", "amount"]],
  ["SELECT * FROM (SELECT s.| FROM sales.orders s) x", ["customer_id", "amount"]],
  ["WITH a AS (SELECT 1 AS id), b AS (SELECT a.| FROM a) SELECT * FROM b", ["id"]],
  ["SELECT q.| FROM (SELECT * FROM (SELECT amount cost FROM sales.orders) x) q", ["cost"]],
  ["SELECT o.| FROM sales.orders o UNION ALL SELECT o.old_id FROM archive.orders o", ["customer_id", "amount"]],
  ["SELECT o.amount FROM sales.orders o UNION ALL SELECT o.| FROM archive.orders o", ["old_id"]],
  ["WITH combined AS (SELECT amount AS price FROM sales.orders UNION SELECT old_id FROM archive.orders) SELECT c.| FROM combined c", ["price"]],
  ["WITH src AS (SELECT amount FROM sales.orders) SELECT amount FROM src UNION SELECT s.| FROM src s", ["amount"]],
  ["SELECT sum(coalesce(o.|, 0)) FROM sales.orders o", ["customer_id", "amount"]],
  ["SELECT row_number() OVER (PARTITION BY o.| ORDER BY o.amount) FROM sales.orders o", ["customer_id", "amount"]],
  ["SELECT q.| FROM (SELECT row_number() OVER (ORDER BY amount) AS seq FROM sales.orders) q", ["seq"]],
  ["SELECT * FROM sales.orders o WHERE EXISTS (SELECT 1 FROM archive.orders o WHERE abs(o.|) > 0)", ["old_id"]],
  ["SELECT coalesce((SELECT max(o.|) FROM archive.orders o), 0) FROM sales.orders o", ["old_id"]],
  ["SELECT o.amount FROM sales.orders o EXCEPT SELECT o.| FROM archive.orders o", ["old_id"]],
  ["SELECT o.amount FROM sales.orders o UNION SELECT old_id FROM archive.orders o WHERE o.|", ["old_id"]],
])("completes only visible fields in %s", async (sql, expected) => {
  expect((await suggest(sql)).map(o => o.label)).toEqual(expected);
});

it("keeps CTE names in their own statement", async () => {
  const sql = "WITH recent AS (SELECT * FROM sales.orders) SELECT * FROM ";
  expect((await suggest(sql + "|")).map(o => o.label)).toContain("recent");
  expect((await suggest(sql + "recent; SELECT * FROM |")).map(o => o.label)).not.toContain("recent");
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
