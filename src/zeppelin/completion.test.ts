import { describe, expect, it } from "vitest";
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { languageExtension } from "../editor/languages";
import { sqlTables } from "../editor/sqlCompletion";
import { frameColumns, interpreterCompletion, resultColumns, sqlCatalog, tablesMadeIn } from "./completion";
import { parsedState } from "../test-editor";

it.each([["python", "spark.pyspark"], ["scala", "spark"]] as const)("uses %s printSchema output for DataFrame columns", async (language, kind) => {
  const source = frameColumns([{ id: "1", status: "FINISHED", text: `%${kind}\norders.printSchema()`,
    results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "root\n |-- cost: double (nullable = true)\n |    |-- nested: int (nullable = true)" }] } }], language);
  const suggest = (doc: string) => source(new CompletionContext(EditorState.create({ doc }), doc.length, false));
  const doc = 'orders.select("co';
  const result = await suggest(doc);
  expect(result?.from).toBe(doc.length - 2);
  expect(result?.options.map(o => o.label)).toEqual(["cost"]);
  expect(await suggest('another.select("')).toBeNull();
});

it("tracks field types through simple projections and removes stale suggestions after reassignment", async () => {
  const cells = ["df.printSchema()", 'a = df.select("id", "cost")', 'b = a.drop("id")', 'c = b.withColumnRenamed("cost", "price")']
    .map((code, i) => ({ id: String(i), status: "FINISHED", text: `%spark.pyspark\n${code}`,
      results: { msg: [{ type: "TEXT", data: " |-- id: int (nullable = false)\n |-- cost: double (nullable = true)" }] } }));
  const doc = 'c.select("';
  const context = new CompletionContext(EditorState.create({ doc }), doc.length, false);
  expect((await frameColumns(cells, "python")(context))?.options).toEqual([{ label: "price", type: "property", detail: "c: double" }]);
  cells.push({ ...cells[0], text: "%spark.pyspark\nc = other()" });
  expect(await frameColumns(cells, "python")(context)).toBeNull();
});

it("keeps unique join fields and the group key but not ambiguous columns", async () => {
  const cells = ["left.printSchema()", "right.printSchema()", 'a = left.alias("l")', 'joined = a.join(right, "id")',
    'totals = joined.groupBy("region").count()'].map((code, i) => ({
    id: String(i), status: "FINISHED", text: `%spark.pyspark\n${code}`, results: { msg: [{ type: "TEXT",
      data: ` |-- id: long (nullable = false)\n |-- name: string (nullable = true)\n |-- ${i ? "region" : "amount"}: string (nullable = true)` }] },
  }));
  const source = frameColumns(cells, "python");
  const labels = async (doc: string) => (await source(new CompletionContext(EditorState.create({ doc }), doc.length, false)))?.options.map(o => o.label);
  expect(await labels('joined.select("')).toEqual(["id", "amount", "region"]);
  expect(await labels('totals.select("')).toEqual(["region", "count"]);
});

it("completes a nested struct without replacing its path or including siblings", async () => {
  const source = frameColumns([{ id: "s", status: "FINISHED", text: "%spark\ndf.printSchema()", results: { msg: [
    { type: "TEXT", data: "root\n |-- info: struct (nullable = true)\n |    |-- city: string (nullable = true)\n |-- id: long (nullable = false)" },
  ] } }], "scala");
  const doc = 'df.select("info.c';
  const result = await source(new CompletionContext(EditorState.create({ doc }), doc.length, false));
  expect(result?.from).toBe(doc.length - 1);
  expect(result?.options.map(o => o.label)).toEqual(["city"]);
});

it("completes the second quoted column without replacing the first", async () => {
  const source = frameColumns([{ id: "a", status: "FINISHED", text: "%pyspark\ndf.printSchema()",
    results: { msg: [{ type: "TEXT", data: " |-- id: long (nullable = false)\n |-- name: string (nullable = true)" }] } }], "python");
  const doc = `df.select("id", 'na`;
  const result = await source(new CompletionContext(EditorState.create({ doc }), doc.length, false));
  expect(result?.from).toBe(doc.length - 2);
  expect(result?.options.map(o => o.label)).toContain("name");
});

describe.each([["python", "spark.pyspark"], ["scala", "spark"]] as const)("%s DataFrame transforms", (language, kind) => {
  const schema = [
    " |-- city: string (nullable = true)",
    " |-- cost: double (nullable = true)",
    " |-- id: long (nullable = false)",
  ];

  async function suggest(expression: string, doc = 'out.select("', fields = schema) {
    const assignment = language === "scala" ? `val out = ${expression} ;` : `out = ${expression}`;
    const cells = ["df.printSchema()", assignment].map((code, index) => ({
      id: String(index), status: "FINISHED", text: `%${kind}\n${code}`,
      results: { msg: [{ type: "TEXT", data: fields.join("\n") }] },
    }));
    const context = new CompletionContext(EditorState.create({ doc }), doc.length, false);
    return (await frameColumns(cells, language)(context))?.options.map(({ label, detail }) => [label, detail]);
  }

  it("keeps types through row filters and limits", async () => {
    expect(await suggest('df.filter("cost > 0").where("id > 1").limit(5)')).toEqual([
      ["city", "out: string"], ["cost", "out: double"], ["id", "out: long"],
    ]);
  });

  it("keeps columns through sorting and duplicate removal", async () => {
    expect(await suggest('df.orderBy("id").sort("city").distinct().dropDuplicates()')).toHaveLength(3);
  });

  it.each(["df", "df.cache()", "df.persist()"])("keeps the schema of %s", async expression => {
    expect(await suggest(expression)).toHaveLength(3);
  });

  it("uses select order instead of schema order", async () => {
    expect(await suggest('df.select("id", "city")')).toEqual([["id", "out: long"], ["city", "out: string"]]);
  });

  const python = language === "python";
  const city = python ? `F.col('city')` : '$"city"';
  const keys = python ? `["id", 'city']` : 'Seq("id", "city")';

  it("keeps types for literal column references and aliases", async () => {
    expect(await suggest(`df.select(${city}.alias("place"), col("id"))`)).toEqual([
      ["place", "out: string"], ["id", "out: long"],
    ]);
  });

  it("only resolves a literal reference on the source frame", async () => {
    const ref = python ? '["city"]' : '("city")';
    expect(await suggest(`df.select(df${ref})`)).toEqual([["city", "out: string"]]);
    expect(await suggest(`df.select(other${ref})`)).toBeUndefined();
  });

  it("accepts simple SQL casts and aliases but not computed SQL", async () => {
    expect(await suggest('df.selectExpr("city AS place", "CAST(id AS double) AS price")'))
      .toEqual([["place", "out: string"], ["price", "out: double"]]);
    expect(await suggest('df.selectExpr("id + 1 AS next")')).toBeUndefined();
  });

  it("uses the cast type in a named projection", async () => {
    const alias = python ? "alias" : "as";
    expect(await suggest(`df.select(col("id").cast("decimal(12, 2)").${alias}("price"))`))
      .toEqual([["price", "out: decimal(12,2)"]]);
  });

  it("infers aliased literals without splitting quoted commas", async () => {
    const flag = python ? "F.lit(True)" : "lit(true)";
    expect(await suggest(`df.select(${flag}.alias("ok"), lit("a,b").alias("text"))`))
      .toEqual([["ok", "out: boolean"], ["text", "out: string"]]);
  });

  it("replaces a column with a typed expression", async () => {
    expect(await suggest('df.withColumn("city", col("id").cast("int"))')).toEqual([
      ["city", "out: integer"], ["cost", "out: double"], ["id", "out: long"],
    ]);
  });

  it("adds a literal column after the known fields", async () => {
    expect((await suggest('df.withColumn("rank", lit(1))'))?.at(-1)).toEqual(["rank", "out: integer"]);
  });

  it("keeps join keys once in the requested order", async () => {
    const args = python ? `on=${keys}, how="left"` : `${keys}, "left"`;
    expect(await suggest(`df.join(df, ${args})`)).toEqual([["id", "out: long"], ["city", "out: string"]]);
  });

  it("rejects missing or repeated join keys", async () => {
    for (const name of ["missing", "id"]) {
      expect(await suggest(`df.join(df, ${keys.replace("city", name)})`)).toBeUndefined();
    }
  });

  it("omits aliases that collide with another output", async () => {
    expect(await suggest(`df.select(${city}.alias("id"), col("id"), col("cost"))`)).toEqual([["cost", "out: double"]]);
  });

  it("rejects an ambiguous source even with an alias", async () => {
    expect(await suggest(`df.select(${city}.alias("place"), col("id"))`, 'out.select("', [...schema, schema[0]])).toBeUndefined();
  });

  it("keeps named group aggregates with their result types", async () => {
    const sum = python ? 'F.sum("id").alias("total")' : 'sum($"id").as("total")';
    expect(await suggest(`df.groupBy("city").agg(${sum}, avg("cost").alias("price"), count("*").alias("n"))`))
      .toEqual([["city", "out: string"], ["total", "out: long"], ["price", "out: double"], ["n", "out: long"]]);
  });

  it("keeps the generated names for grouped numeric results", async () => {
    expect(await suggest('df.groupBy("city").mean("id", "cost")')).toEqual([
      ["city", "out: string"], ["avg(id)", "out: double"], ["avg(cost)", "out: double"],
    ]);
  });

  it("widens decimal sums and averages but keeps the minimum type", async () => {
    const fields = [" |-- price: decimal(12,2) (nullable = true)"];
    const expr = 'df.groupBy().agg(sum("price").alias("s"), avg("price").alias("a"), min("price").alias("m"))';
    expect(await suggest(expr, 'out.select("', fields)).toEqual([
      ["s", "out: decimal(22,2)"], ["a", "out: decimal(16,6)"], ["m", "out: decimal(12,2)"],
    ]);
  });

  it.each(['df.select(col(name))', 'df.select(col("city").cast("unknown"))', 'df.select(lit(value).alias("x"))',
    'df.groupBy("city").sum("city")', 'df.groupBy("missing").max("id")', 'df.join(df, keys)'])(
    "does not guess the output of %s", async expression => {
      expect(await suggest(expression)).toBeUndefined();
    },
  );

  it.each(['df.select("city", "city", "id")', 'df.withColumnRenamed("cost", "city")'])(
    "omits ambiguous output names from %s", async expression => {
      expect(await suggest(expression)).toEqual([["id", "out: long"]]);
    },
  );

  it("does not resolve an ambiguous struct path", async () => {
    const struct = [" |-- info: struct (nullable = true)", " |    |-- city: string (nullable = true)"];
    expect(await suggest("df", 'df.select("info.', [...struct, ...struct])).toBeUndefined();
  });

  it("rejects a join with a duplicate key name", async () => {
    expect(await suggest('df.join(df, "id")', 'out.select("', [...schema, schema[2]])).toBeUndefined();
  });

  it("keeps grouping keys in order before the count", async () => {
    expect(await suggest('df.groupBy("id", "city").count()')).toEqual([
      ["id", "out: long"], ["city", "out: string"], ["count", "out: long"],
    ]);
  });

  it("suggests only count for a global group", async () => {
    expect(await suggest("df.groupBy().count()")).toEqual([["count", "out: long"]]);
  });

  it.each(["sum", "avg", "mean", "min", "max"])("suggests numeric fields for grouped %s", async method => {
    expect(await suggest("df", `df.groupBy("city").${method}("`)).toEqual([["cost", "df: double"], ["id", "df: long"]]);
  });

  it("does not assume that an unknown transform preserves fields", async () => {
    expect(await suggest("df.other().limit(1)")).toBeUndefined();
  });
});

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
    ])).toEqual(["big", "db.t", "g", "nums", "old"]);
  });
});
