// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { sqlCatalog } from "../../zeppelin/completion";
import { catalogResults, catalogTables } from "../../zeppelin/catalog";
import DataExplorer from "./DataExplorer";

afterEach(cleanup);

function result(sql: string, data: string) {
  return { id: sql, status: "FINISHED", text: `%spark.sql\n${sql}`, results: { msg: [{ type: "TABLE", data }] } };
}

const paragraphs = [
  result("SHOW CATALOGS", "catalog\nspark_catalog\n"),
  result("SHOW DATABASES IN `spark_catalog`", "namespace\ndefault\n"),
  result("SHOW TABLES IN `spark_catalog`.`default`", "namespace\ttableName\tisTemporary\ndefault\torders\tfalse\n\tdemo\ttrue\n"),
  result("DESCRIBE TABLE `spark_catalog`.`default`.`orders`", "col_name\tdata_type\tcomment\nprice\tbigint\tnull\n"),
];

it("keeps the saved database after the active database changes", () => {
  const data = catalogResults([result("SHOW TABLES", "namespace\ttableName\tisTemporary\nsales\torders\tfalse")]);
  expect(catalogTables(data("SHOW TABLES"), "")[0].path).toBe("`sales`.`orders`");
});

it("does not replace Spark results with metadata from a different SQL interpreter", () => {
  const data = catalogResults([result("SHOW DATABASES", "namespace\nsales"),
    { ...result("SHOW DATABASES", "namespace\nother"), text: "%other.sql SHOW DATABASES" }]);
  expect(data("SHOW DATABASES")?.rows).toEqual([["sales"]]);
});

it("browses saved metadata without running a job and qualifies a preview only on request", () => {
  const run = vi.fn();
  const { getByText, getByLabelText } = render(() =>
    <DataExplorer busy={false} close={vi.fn()} run={run} note={{ id: "n", name: "Example", paragraphs }} />);
  const select = (field: string, value: string) => fireEvent.change(getByLabelText(field), { target: { value } });
  select("Catalog", "spark_catalog");
  select("Database", "default");
  select("Table", "`spark_catalog`.`default`.`orders`");
  expect(getByText("price | bigint | null")).toBeTruthy();
  fireEvent.click(getByText("Preview"));
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(getByText("Add and run"));
  expect(run).toHaveBeenCalledExactlyOnceWith("%spark.sql\nSELECT * FROM `spark_catalog`.`default`.`orders` LIMIT 20");
  select("Table", "`demo`");
  fireEvent.click(getByText("Partitions"));
  fireEvent.click(getByText("Add and run"));
  expect(run).toHaveBeenLastCalledWith("%spark.sql\nSHOW PARTITIONS `demo`");
});

it("uses qualified names for persistent tables but not temporary views in completion", () => {
  const { columns } = sqlCatalog(paragraphs);
  expect(columns.get("spark_catalog.default.orders")).toEqual(["price"]);
  expect(columns.has("spark_catalog.default")).toBe(true);
  expect(columns.has("demo")).toBe(true);
  expect(columns.has("spark_catalog.default.demo")).toBe(false);
});

it.each([
  ["PySpark", "%spark.pyspark", "orders = spark.range(3)", "True"],
  ["Scala", "%spark", "val orders = spark.range(3)", "true"],
])("builds %s inspections without running code on selection", (language, directive, assignment, flag) => {
  const run = vi.fn();
  const cell = { id: "x", status: "FINISHED", text: `${directive}\n${assignment}` };
  const { getByText, getByLabelText, queryByText } = render(() =>
    <DataExplorer busy={false} close={vi.fn()} run={run} note={{ id: "n", name: "Test", paragraphs: [cell] }} />);
  fireEvent.click(getByText("DataFrame"));
  fireEvent.change(getByLabelText("DataFrame language"), { target: { value: language } });
  fireEvent.change(getByLabelText("Saved assignments"), { target: { value: "orders" } });
  expect(run).not.toHaveBeenCalled();
  for (const [mode, statement] of [
    ["Schema", "orders.printSchema()"], ["Preview", "z.show(orders.limit(20))"],
    ["Statistics", "z.show(orders.describe())"], ["Plan", `orders.explain(${flag})`],
  ]) {
    fireEvent.click(getByText(mode));
    if (mode === "Statistics") expect(getByText(/full dataset/)).toBeTruthy();
    fireEvent.click(getByText("Add and run"));
    expect(run).toHaveBeenLastCalledWith(`${directive}\n${statement}`);
  }
  fireEvent.input(getByLabelText("DataFrame name"), { target: { value: "orders.count()" } });
  expect(queryByText("Add and run")).toBeNull();
});
