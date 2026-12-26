// @vitest-environment jsdom
import { forEachDiagnostic, forceLinting } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { expect, it } from "vitest";
import { languageExtension } from "./languages";
import { sqlDiagnostics } from "./sqlDiagnostics";

async function warnings(sql: string) {
  const columns = new Map([["db.orders", ["id", "amount", "address"]], ["db.people", ["ID", "name"]]]);
  const view = new EditorView({ doc: `%spark.sql\n${sql}`, extensions: [
    await languageExtension("spark.sql"), sqlDiagnostics(columns, new Set(["db"])),
  ] });
  try {
    forceLinting(view);
    await new Promise(resolve => setTimeout(resolve, 0));
    const results: string[] = [];
    forEachDiagnostic(view.state, (d, from, to) => results.push(`${view.state.sliceDoc(from, to)}: ${d.message}`));
    return results;
  } finally { view.destroy(); }
}

it.each([
  ["SELECT id FROM db.orders o JOIN db.people p ON o.id=p.id", "id: Ambiguous column"],
  ["SELECT o.missing FROM db.orders o", "o.missing: missing is not"],
  ["SELECT z.amount FROM db.orders o", "z.amount: Unknown alias"],
  ["SELECT total, amount AS total FROM db.orders", "total: total is not"],
  ["SELECT amount FROM db.missing", "db.missing: db.missing is not"],
  ["SELECT id FROM db.orders; SELECT missing FROM db.people", "missing: missing is not"],
  ["SELECT p.name FROM db.orders o LEFT SEMI JOIN db.people p ON o.id = p.id", "p.name: Unknown alias"],
  ["SELECT * FROM db.orders CROSS JOIN db.people", "CROSS JOIN: Cross join can multiply"],
  ["SELECT amount FROM db.orders ORDER BY amount", "ORDER BY: Global sort"],
])("reports a local schema warning for %s", async (sql, message) => {
  expect((await warnings(sql))[0]).toContain(message);
});

it.each([
  "SELECT o.amount, address.city FROM db.orders o",
  "SELECT 'cross join' FROM db.orders ORDER BY amount LIMIT 1",
  "SELECT missing FROM other.table_name",
  "SELECT id FROM db.orders JOIN db.people USING (id)",
  "SELECT id FROM (SELECT id FROM db.people) s",
  "SELECT count(*) AS total, 'literal' FROM db.orders",
  "SELECT o. FROM db.orders o",
  "SELECT row_number() OVER (PARTITION BY o.id ORDER BY o.amount) AS seq FROM db.orders o",
  "SELECT amount FROM db.orders UNION ALL SELECT name FROM db.people",
  "WITH x AS (SELECT amount AS cost FROM db.orders) SELECT cost FROM x",
  "SELECT id FROM db.orders o LEFT SEMI JOIN db.people p ON o.id = p.id",
  "SELECT id FROM db.orders o ANTI JOIN db.people p ON o.id = p.id",
  "SELECT field FROM db.orders UNPIVOT (value FOR field IN (amount))",
  "SELECT id FROM db.orders_${day}",
  "SELECT o.id FROM db.orders VERSION AS OF 3 o",
  "SELECT o.id FROM db.orders TABLESAMPLE (10 PERCENT) o",
  "SELECT amount * 2 AS total, amount net, total, net.value FROM db.orders",
])("does not guess about %s", async sql => expect(await warnings(sql)).toEqual([]));

it("checks a statement at the end of a long cell", async () => {
  const comments = "-- a line that makes the cell longer than the first parse\n".repeat(500);
  expect((await warnings(`${comments}SELECT o.missing FROM db.orders o`))[0]).toContain("o.missing: missing is not");
});
