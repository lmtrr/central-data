import { expect, it } from "vitest";
import { createTable, ddlGap, type DdlTable, partitionCondition } from "./tableDdl";

const table: DdlTable = {
  name: "orders", database: "sales", type: "EXTERNAL_TABLE", location: "hdfs://nn/sales/orders", format: "Text",
  inputFormat: "in.Text", outputFormat: "out.Text", serde: "lazy.SerDe",
  serdeParameters: [{ name: "field.delim", value: "\u0001" }],
  columns: [{ name: "id", type: "bigint", comment: "the 'key'" }, { name: "odd`name", type: "string", comment: null }],
  partitionKeys: [{ name: "day", type: "date", comment: null }],
  bucketColumns: ["id"], bucketCount: 8, sortColumns: ["id ASC"], skewedColumns: [],
  parameters: [{ name: "comment", value: "All\norders" }, { name: "numFiles", value: "7" }, { name: "team", value: "data" }],
};

it("writes a Hive table with its partitions, buckets, storage and properties", () => {
  expect(createTable(table)).toBe(`CREATE EXTERNAL TABLE \`sales\`.\`orders\` (
  \`id\` bigint COMMENT 'the \\'key\\'',
  \`odd\`\`name\` string
)
COMMENT 'All\\norders'
PARTITIONED BY (
  \`day\` date
)
CLUSTERED BY (\`id\`) SORTED BY (\`id\` ASC) INTO 8 BUCKETS
ROW FORMAT SERDE 'lazy.SerDe'
WITH SERDEPROPERTIES (
  'field.delim' = '\\u0001'
)
STORED AS INPUTFORMAT 'in.Text'
OUTPUTFORMAT 'out.Text'
LOCATION 'hdfs://nn/sales/orders'
TBLPROPERTIES (
  'team' = 'data'
);`);
});

it("writes a Spark table with its provider and options, and no location for a managed table", () => {
  const spark = {
    ...table, type: "MANAGED_TABLE", bucketColumns: [], bucketCount: null, sortColumns: [],
    serdeParameters: [{ name: "path", value: "/x" }, { name: "header", value: "true" }],
    parameters: [{ name: "spark.sql.sources.provider", value: "csv" }, { name: "spark.sql.create.version", value: "3.5" }],
  };
  expect(createTable(spark)).toBe(`CREATE TABLE \`sales\`.\`orders\` (
  \`id\` bigint COMMENT 'the \\'key\\'',
  \`odd\`\`name\` string,
  \`day\` date
)
USING csv
OPTIONS (
  'header' = 'true'
)
PARTITIONED BY (\`day\`);`);
});

it("writes the location of an external Spark table one time", () => {
  const ddl = createTable({
    ...table, location: "s3a://bucket/events", serdeParameters: [{ name: "path", value: "s3a://bucket/events" }],
    parameters: [{ name: "spark.sql.sources.provider", value: "json" }],
  });
  expect(ddl).toContain("LOCATION 's3a://bucket/events'");
  expect(ddl.split("s3a://bucket/events")).toHaveLength(2);
});

it.each([
  ["struct<user-agent:string>", "struct<`user-agent`:string>"],
  ["struct<date:string,order:int>", "struct<`date`:string,`order`:int>"],
  ["array<struct<price:decimal(10,2),a b:map<string,struct<_id:int>>,n:int>>",
    "array<struct<`price`:decimal(10,2),`a b`:map<string,struct<`_id`:int>>,`n`:int>>"],
  ["struct<xsi:type:string,size(kg):double,a,b:int>", "struct<`xsi:type`:string,`size(kg)`:double,`a,b`:int>"],
  ["struct<odd`name:string>", "struct<`odd``name`:string>"],
  ["struct<none:struct<>,b:int>", "struct<`none`:struct<>,`b`:int>"],
  ["struct<a:int, b:string>", "struct<`a`:int, `b`:string>"],
  ["map<string,decimal(10,2)>", "map<string,decimal(10,2)>"],
])("quotes the nested names of %s", (type, expected) => {
  expect(createTable({ ...table, columns: [{ name: "c", type, comment: null }] })).toContain(`\`c\` ${expected}\n`);
});

it.each([
  ["a format with its own metadata", { ...table, format: "Iceberg" }, /Iceberg/],
  ["a storage handler", { ...table, parameters: [{ name: "storage_handler", value: "x" }] }, /SHOW CREATE TABLE/],
  ["Spark buckets", { ...table, parameters: [{ name: "spark.sql.sources.schema.numBuckets", value: "4" }] }, /SHOW CREATE TABLE/],
  ["skewed columns", { ...table, skewedColumns: ["id"] }, /SHOW CREATE TABLE/],
  ["the table of an index", { ...table, type: "INDEX_TABLE" }, /CREATE INDEX/],
])("does not write an incomplete statement for %s", (_case, incomplete, reason) => {
  expect(ddlGap(incomplete)).toMatch(reason);
});

it("has no gap for a normal table", () => expect(ddlGap(table)).toBeNull());

it("makes no statement for a table without columns", () => {
  expect(ddlGap({ ...table, columns: [] })).toBe("The catalog has no columns for this table, so the app cannot make a complete statement.");
});

it("makes a condition with the type of each partition key", () => {
  const keys = [["day", "date"], ["hour", "int"], ["shop", "string"]].map(([name, type]) => ({ name, type, comment: null }));
  expect(partitionCondition(keys, "day=2025-12-21/hour=07/shop=a%2Fb'c=d")).toBe("`day` = DATE '2025-12-21' AND `hour` = 07 AND `shop` = 'a/b\\'c=d'");
  expect(partitionCondition(keys, "day=__HIVE_DEFAULT_PARTITION__/hour=x/shop=1")).toBe("`day` IS NULL AND `hour` = 'x' AND `shop` = '1'");
  // Hive finds no row when it compares a boolean key with a text.
  const flag = [{ name: "new", type: "boolean", comment: null }];
  expect(partitionCondition(flag, "new=true")).toBe("`new` = true");
  expect(partitionCondition(flag, "new=x")).toBe("`new` = 'x'");
});
