// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { upsertConnection } from "../../connections/changes";
import { sqlCatalog } from "../../zeppelin/sqlCatalog";
import { catalogResults, catalogTables } from "../../zeppelin/catalog";
import { interpreterResolver } from "../../zeppelin/interpreters";
import { sparkWorkspace } from "../../zeppelin/workspace";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import DataExplorer from "./DataExplorer";

afterEach(() => { cleanup(); localStorage.clear(); });

function result(sql: string, data: string) {
  return { id: sql, status: "FINISHED", text: `%spark.sql\n${sql}`, results: { msg: [{ type: "TABLE", data }] } };
}

const paragraphs = [
  result("SHOW CATALOGS", "catalog\nspark_catalog\n"),
  result("SHOW DATABASES IN `spark_catalog`", "namespace\ndefault\n"),
  result("SHOW TABLES IN `spark_catalog`.`default`", "namespace\ttableName\tisTemporary\ndefault\torders\tfalse\n\tdemo\ttrue\n"),
  result("DESCRIBE TABLE `spark_catalog`.`default`.`orders`", "col_name\tdata_type\tcomment\nprice\tbigint\tnull\n"),
];

function browse(key: string, cells: ZeppelinParagraph[] = paragraphs) {
  const run = vi.fn();
  const app = render(() => {
    const workspace = sparkWorkspace(key, () => cells, () => interpreterResolver("spark.sql", null));
    return <DataExplorer note={{ id: "n", name: "Test", paragraphs: cells }} workspace={workspace}
      run={run} busy={false} close={vi.fn()} />;
  });
  fireEvent.click(app.getByText("Workspace"));
  return { ...app, run };
}

it("compares local fields and partition keys without running queries", () => {
  const app = browse("note:a:n", [
    result("DESCRIBE db.a", "col_name\tdata_type\nid\tint\nold\tstring\nday\tdate"),
    result("DESCRIBE db.b", "col_name\tdata_type\nid\tbigint\ncost\tdouble\nday\tdate\n# Partition Information\n# col_name\tdata_type\nday\tdate"),
  ]);
  fireEvent.click(app.getByText("Compare"));
  fireEvent.change(app.getByLabelText("Base schema"), { target: { value: "db.a" } });
  fireEvent.change(app.getByLabelText("Target schema"), { target: { value: "db.b" } });
  for (const change of ["Changed id: int to bigint", "Changed day: date to date (partition)", "Removed old: string", "Added cost: double"]) {
    expect(app.getByText(change)).toBeTruthy();
  }
  expect(app.run).not.toHaveBeenCalled();
});

it("compares elapsed time only for identical SQL", () => {
  const app = browse("note:a:n", [2, 3, 1].map((seconds, i) => ({
    ...result(i === 1 ? "SELECT 2" : "SELECT 1", "id\n1"), id: String(i),
    dateStarted: `2026-01-01T12:0${i}:00Z`, dateFinished: `2026-01-01T12:0${i}:0${seconds}Z`,
  })));
  fireEvent.click(app.getByText("Queries"));
  expect(app.getAllByText(/vs previous identical SQL/)).toHaveLength(1);
  expect(app.getByText(/-50% vs previous identical SQL/)).toBeTruthy();
});

it("keeps executed SQL across edits and reruns only in the open workspace", () => {
  const first = { ...result("SELECT 1", "id\n1"), dateFinished: "2026-01-01T12:00:00Z" };
  const [cells, setCells] = createSignal([first]);
  const app = render(() => {
    const workspace = sparkWorkspace("note:a:n", cells, () => interpreterResolver("spark.sql", null));
    return <DataExplorer note={{ id: "n", name: "Test", paragraphs: cells() }} workspace={workspace} run={vi.fn()} busy={false} close={vi.fn()} />;
  });
  fireEvent.click(app.getByText("Queries"));
  setCells([{ ...first, text: "%spark.sql\nSELECT 2" }]);
  expect(app.container.textContent).not.toContain("SELECT 2");
  setCells([{ ...first, text: "%spark.sql\nSELECT 2", dateFinished: "2026-01-01T12:01:00Z" }]);
  expect([...app.container.querySelectorAll("pre")].map(p => p.textContent)).toEqual(["SELECT 2", "SELECT 1"]);
  fireEvent.input(app.getByLabelText("Filter query history"), { target: { value: "select 1" } });
  expect(app.container.querySelectorAll("pre")).toHaveLength(1);
  expect(localStorage.length).toBe(0);
});

it("saves only schema metadata on request and separates connections and notes", () => {
  const app = browse("note:a:n", [...paragraphs,
    result("DESCRIBE TABLE spark_catalog.default.orders", "col_name\tdata_type\tcomment\nprice\tbigint\tprivate_comment\nday\tdate\t\n# Partition Information\n# col_name\tdata_type\nday\tdate"),
    result("SELECT * FROM spark_catalog.default.orders", "name\nprivate_row"),
    result("SHOW PARTITIONS spark_catalog.default.orders", "partition\nday=private_day"),
  ]);
  expect(app.getByText("Partition key")).toBeTruthy();
  expect(app.run).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  fireEvent.click(app.getByText("Save metadata"));
  const stored = localStorage.getItem(localStorage.key(0)!)!;
  expect(stored).not.toMatch(/private_|demo|SELECT|DESCRIBE|PARTITIONS/);
  app.unmount();
  for (const key of ["note:b:n", "note:a:other"]) {
    const other = browse(key, []);
    expect(other.queryByText("price")).toBeNull();
    other.unmount();
  }
  const restored = browse("note:a:n", []);
  fireEvent.input(restored.getByLabelText("Find tables or columns"), { target: { value: "PRICE" } });
  expect(restored.getByText("price")).toBeTruthy();
  expect(restored.run).not.toHaveBeenCalled();
  fireEvent.click(restored.getByText("Add and run"));
  expect(restored.run).toHaveBeenCalledExactlyOnceWith("%spark.sql\nDESCRIBE TABLE `spark_catalog`.`default`.`orders`");
  fireEvent.click(restored.getByText("Clear local copy"));
  expect(restored.queryByText("price")).toBeNull();
  expect(localStorage.length).toBe(0);
});

it("prefers current Spark schemas and excludes failed and non-Spark metadata", () => {
  const app = browse("note:a:n");
  fireEvent.click(app.getByText("Save metadata"));
  app.unmount();
  const sql = "DESCRIBE TABLE spark_catalog.default.orders";
  const next = browse("note:a:n", [
    result(sql, "col_name\tdata_type\nnew_price\tdouble"),
    { ...result(sql, "col_name\tdata_type\nbad\tint"), status: "ERROR" },
    { ...result(sql, "col_name\tdata_type\nwrong\tint"), text: `%other.sql ${sql}` },
  ]);
  expect(next.getByText("new_price")).toBeTruthy();
  expect(next.queryByText("price")).toBeNull();
  next.unmount();
  const empty = browse("note:a:n", [result("SHOW TABLES IN spark_catalog.default", "namespace\ttableName\tisTemporary\n")]);
  expect(empty.queryByText("orders")).toBeNull();
});

it("keeps a newer description even when an older table list appears later in the note", () => {
  const app = browse("note:a:n", [
    { ...result("DESCRIBE db.orders", "col_name\tdata_type\namount\tdecimal"), dateFinished: "2026-01-01T12:00:10Z" },
    { ...result("SHOW TABLES IN db", "namespace\ttableName\tisTemporary\n"), dateFinished: "2026-01-01T12:00:00Z" },
  ]);
  expect(app.getByText("amount")).toBeTruthy();
});

it("does not attach old results to edited SQL until the new query finishes", () => {
  const original = { ...result("DESCRIBE db.orders", "col_name\tdata_type\namount\tdecimal"), dateFinished: "2026-01-01T12:00:00Z" };
  const [cells, setCells] = createSignal([original]);
  createRoot(dispose => {
    const workspace = sparkWorkspace("note:a:n", cells, () => interpreterResolver("spark.sql", null));
    expect(workspace.tables()[0].path).toBe("db.orders");
    const edit = { ...original, text: "%spark.sql DESCRIBE db.other" };
    setCells([edit]);
    expect(workspace.tables()).toEqual([]);
    setCells([{ ...edit, dateFinished: "2026-01-01T12:01:00Z" }]);
    expect(workspace.tables()[0].path).toBe("db.other");
    dispose();
  });
});

it.each(["url", "username", "zeppelinUser"])("drops local snapshots after a change to %s", field => {
  const connection = { id: "a", type: "zeppelin", name: "Test", authType: "basic", url: "http://first" } as const;
  upsertConnection(connection);
  const app = browse("note:a:n");
  fireEvent.click(app.getByText("Save metadata"));
  app.unmount();
  const reopened = browse("note:a:n", []);
  expect(reopened.getByText("price")).toBeTruthy();
  upsertConnection({ ...connection, [field]: "different" });
  expect(reopened.queryByText("price")).toBeNull();
  expect(localStorage.length).toBe(0);
});

it("keeps the saved database after the active database changes", () => {
  const data = catalogResults([result("SHOW TABLES", "namespace\ttableName\tisTemporary\nsales\torders\tfalse")]);
  expect(catalogTables(data("SHOW TABLES"), "")[0].path).toBe("`sales`.`orders`");
});

it("does not replace Spark results with metadata from a different SQL interpreter", () => {
  const data = catalogResults([result("SHOW DATABASES", "namespace\nsales"),
    { ...result("SHOW DATABASES", "namespace\nother"), text: "%other.sql SHOW DATABASES" }]);
  expect(data("SHOW DATABASES")?.rows).toEqual([["sales"]]);
});

it("inspects only current Spark SQL plan tables without a catalog selection", () => {
  const plan = result("EXPLAIN FORMATTED SELECT count(*) FROM sales", "plan\nExchange\n+- Scan sales");
  const app = browse("note:a:n", [
    { ...plan, id: "failed", status: "ERROR" },
    { ...plan, id: "edited", dateFinished: "2026-01-01T12:00:00Z", dateUpdated: "2026-01-01T12:01:00Z" },
    { ...plan, id: "other", text: plan.text.replace("spark.sql", "other.sql") },
    { ...plan, id: "error", results: { ...plan.results, code: "ERROR" } },
    result("SELECT 'Exchange' AS plan", "plan\nExchange"),
    plan,
  ]);
  fireEvent.click(app.getByText("Plans"));
  const base = app.getByLabelText("Base plan");
  expect(base.querySelectorAll("option")).toHaveLength(2);
  expect(base.textContent).toContain("Cell 6: EXPLAIN FORMATTED");
  fireEvent.change(base, { target: { value: plan.id } });
  expect(app.getByLabelText("Physical plan").children).toHaveLength(2);
  expect(app.getByText(/Exchange: check/)).toBeTruthy();
  expect(app.run).not.toHaveBeenCalled();
});

it("compares plan lines and checks by cell even for identical SQL", () => {
  const plan = result("EXPLAIN FORMATTED SELECT * FROM sales", "plan\nExchange\n+- Scan sales");
  const other = result(plan.id, "plan\nCartesianProduct\n+- Scan sales");
  const app = browse("note:a:n", [plan, { ...other, id: "second" }, { ...plan, id: "third" }]);
  fireEvent.click(app.getByText("Plans"));
  fireEvent.change(app.getByLabelText("Base plan"), { target: { value: plan.id } });
  fireEvent.change(app.getByLabelText("Target plan"), { target: { value: "second" } });
  const diff = app.getByLabelText("Plan changes");
  expect(diff.querySelector("del")?.textContent).toBe("- Exchange\n");
  expect(diff.querySelector("ins")?.textContent).toBe("+ CartesianProduct\n");
  expect(app.getByText(/New check: Cartesian product/)).toBeTruthy();
  expect(app.getByText(/Base only: Exchange/)).toBeTruthy();
  fireEvent.change(app.getByLabelText("Target plan"), { target: { value: "third" } });
  expect(app.getByText("Plan text matches.")).toBeTruthy();
  expect(app.run).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it("shows checks for operators in a saved Spark plan without running another job", () => {
  const plan = result("EXPLAIN FORMATTED SELECT * FROM `spark_catalog`.`default`.`orders` LIMIT 20",
    "plan\nExchange SinglePartition\n+- Exchange\n   +- CartesianProduct\n(1) Exchange\nDetails");
  const run = vi.fn();
  const app = render(() => <DataExplorer busy={false} close={vi.fn()} run={run}
    note={{ id: "n", name: "Example", paragraphs: [...paragraphs, plan] }} />);
  for (const [field, value] of [["Catalog", "spark_catalog"], ["Database", "default"], ["Table", "`spark_catalog`.`default`.`orders`"]]) {
    fireEvent.change(app.getByLabelText(field), { target: { value } });
  }
  fireEvent.click(app.getByText("Plan"));
  expect(app.getByText(/Cartesian product:/)).toBeTruthy();
  expect(app.getByText(/Single partition:/)).toBeTruthy();
  expect(app.getAllByText(/Exchange:/)).toHaveLength(1);
  const tree = app.getByLabelText("Physical plan");
  expect(tree.children).toHaveLength(3);
  expect(tree.lastElementChild?.textContent).toBe("CartesianProduct");
  expect(run).not.toHaveBeenCalled();
});

it("browses saved metadata without running a job and qualifies a preview only on request", () => {
  const run = vi.fn();
  const { container, getByText, getByLabelText } = render(() =>
    <DataExplorer busy={false} close={vi.fn()} run={run} note={{ id: "n", name: "Example", paragraphs }} />);
  const select = (field: string, value: string) => fireEvent.change(getByLabelText(field), { target: { value } });
  select("Catalog", "spark_catalog");
  select("Database", "default");
  select("Table", "`spark_catalog`.`default`.`orders`");
  const texts = (cells: string) => [...container.querySelectorAll(`table.data ${cells}`)].map(cell => cell.textContent);
  expect(texts("th")).toEqual(["col_name", "data_type", "comment"]);
  expect(texts("td")).toEqual(["price", "bigint", "null"]);
  fireEvent.click(getByText("Preview"));
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(getByText("Add and run"));
  expect(run).toHaveBeenCalledExactlyOnceWith("%spark.sql\nSELECT * FROM `spark_catalog`.`default`.`orders` LIMIT 20");
  for (const [action, sql] of [["Plan", "EXPLAIN FORMATTED SELECT * FROM `spark_catalog`.`default`.`orders` LIMIT 20"],
    ["Definition", "SHOW CREATE TABLE `spark_catalog`.`default`.`orders`"]]) {
    fireEvent.click(getByText(action));
    expect(getByText(sql)).toBeTruthy();
    fireEvent.click(getByText("Add and run"));
    expect(run).toHaveBeenLastCalledWith(`%spark.sql\n${sql}`);
  }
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

it("keeps the selected items in the lists after another cell runs", () => {
  const [cells, setCells] = createSignal<ZeppelinParagraph[]>(paragraphs);
  const app = render(() => {
    const workspace = sparkWorkspace("note:a:n", cells, () => interpreterResolver("spark.sql", null));
    return <DataExplorer note={{ id: "n", name: "Test", paragraphs: cells() }} workspace={workspace} run={vi.fn()} busy={false} close={vi.fn()} />;
  });
  const list = (label: string) => app.getByLabelText(label) as HTMLSelectElement;
  const choices = { Catalog: "spark_catalog", Database: "default", Table: "`spark_catalog`.`default`.`orders`" };
  for (const [label, value] of Object.entries(choices)) fireEvent.change(list(label), { target: { value } });
  setCells([...paragraphs, result("DESCRIBE TABLE db.a", "col_name\tdata_type\nid\tint")]);
  expect(Object.keys(choices).map((label) => list(label).value)).toEqual(Object.values(choices));
  fireEvent.click(app.getByText("Compare"));
  fireEvent.change(list("Base schema"), { target: { value: "db.a" } });
  setCells([...cells(), result("DESCRIBE TABLE db.b", "col_name\tdata_type\nid\tint")]);
  expect(list("Base schema").value).toBe("db.a");
});

it("keeps the chosen table when the user looks at a different tab", () => {
  const app = browse("note:a:n");
  fireEvent.click(app.getByText("Catalog"));
  fireEvent.change(app.getByLabelText("Catalog"), { target: { value: "spark_catalog" } });
  fireEvent.change(app.getByLabelText("Database"), { target: { value: "default" } });
  fireEvent.change(app.getByLabelText("Table"), { target: { value: app.getByText<HTMLOptionElement>("orders").value } });
  fireEvent.click(app.getByText("Compare"));
  fireEvent.click(app.getByText("Catalog"));
  expect(app.getByText("bigint")).toBeTruthy();
});

it("reads the results of a cell with a short name that runs with Spark SQL", () => {
  const cells = [{ ...result("SHOW CATALOGS", "catalog\nspark_catalog\n"), text: "%sql\nSHOW CATALOGS" },
    { ...result("DESCRIBE db.orders", "col_name\tdata_type\nprice\tbigint"), text: "%sql\nDESCRIBE db.orders" }];
  const resolve = interpreterResolver("spark", [{ id: "spark", name: "spark", interpreters: ["spark", "sql"] }]);
  const app = render(() => <DataExplorer note={{ id: "n", name: "Test", paragraphs: cells }} resolve={resolve}
    workspace={sparkWorkspace("note:a:n", () => cells, () => resolve)} run={vi.fn()} busy={false} close={vi.fn()} />);
  expect(app.getByRole("option", { name: "spark_catalog" })).toBeTruthy();
  fireEvent.click(app.getByText("Workspace"));
  expect(app.getByText("price")).toBeTruthy();
});

it("resolves a result with the default of its run, also when the app learns that default after the run", () => createRoot(dispose => {
  const resolveWith = (group: string) => interpreterResolver(group, [
    { id: "spark", name: "spark", interpreters: ["spark", "sql"] }, { id: "hive", name: "hive", interpreters: ["sql"] },
  ]);
  const [group, setGroup] = createSignal("spark");
  const [checking, setChecking] = createSignal(false);
  const run = (table: string, minute: number) => ({
    ...result("", "col_name\tdata_type\nid\tint"), id: table, text: `%sql\nDESCRIBE db.${table}`, dateFinished: `2026-01-01T12:0${minute}:00Z`,
  });
  const [cells, setCells] = createSignal([run("a", 1)]);
  const workspace = sparkWorkspace("note:a:n", cells, () => resolveWith(group()), () => checking() ? undefined : group());
  setChecking(true);
  setCells([...cells(), run("b", 2)]);
  setGroup("hive");
  setChecking(false);
  expect(workspace.tables().map(table => table.path)).toEqual(["db.a"]);
  expect(workspace.queries().map(query => query.sql)).toEqual(["DESCRIBE db.a"]);
  dispose();
}));
