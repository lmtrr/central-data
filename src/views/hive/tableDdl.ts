interface Column { name: string; type: string | null; comment: string | null }
interface Property { name: string; value: string | null }

export interface DdlTable {
  name: string;
  database: string;
  type: string | null;
  location: string | null;
  format: string | null;
  inputFormat: string | null;
  outputFormat: string | null;
  serde: string | null;
  serdeParameters: Property[];
  columns: Column[];
  partitionKeys: Column[];
  bucketColumns: string[];
  bucketCount: number | null;
  sortColumns: string[];
  skewedColumns: string[];
  parameters: Property[];
}

const SPARK_PREFIX = "spark.sql.";
const SPARK_PROVIDER = "spark.sql.sources.provider";
const SPARK_BUCKETS = "spark.sql.sources.schema.numBuckets";
const HIVE_PROVIDER = "hive";
const STORAGE_HANDLER = "storage_handler";
const COMMENT = "comment";
const EXTERNAL_TABLE = "EXTERNAL_TABLE";
const INDEX_TABLE = "INDEX_TABLE";
// These formats keep their partitions and settings in their own metadata files.
const OWN_METADATA_FORMATS = new Set(["Iceberg", "Delta", "Hudi"]);
// The catalog or the engine writes these values.
const GENERATED_PROPERTIES = new Set([
  COMMENT, "EXTERNAL", "transient_lastDdlTime", "last_modified_by", "last_modified_time", "COLUMN_STATS_ACCURATE",
  "numFiles", "numFilesErasureCoded", "numPartitions", "numRows", "rawDataSize", "totalSize",
]);
const GENERATED_SPARK_OPTIONS = new Set(["path", "serialization.format"]);
const ESCAPES: Record<string, string> = { "\\": "\\\\", "'": "\\'", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

export const quoted = (identifier: string) => `\`${identifier.replaceAll("`", "``")}\``;

function text(value: string): string {
  const escaped = value.replace(/[\\'\u0000-\u001f\u007f]/g, (char) =>
    ESCAPES[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `'${escaped}'`;
}

const NULL_PARTITION = "__HIVE_DEFAULT_PARTITION__";
const NUMBER_TYPE = /^(tinyint|smallint|int|integer|bigint|float|double|decimal)\b/i;
const NUMBER = /^-?\d+(\.\d+)?$/;
const BOOLEAN = /^(true|false)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function partitionLiteral(type: string | null, value: string): string {
  const name = type?.toLowerCase();
  if (NUMBER_TYPE.test(name ?? "") && NUMBER.test(value)) return value;
  if (name === "boolean" && BOOLEAN.test(value)) return value;
  return name === "date" && DATE.test(value) ? `DATE ${text(value)}` : text(value);
}

/** Makes the condition for a partition name such as "day=2025-12-21/shop=a%2Fb". */
export function partitionCondition(keys: Column[], partition: string): string {
  const values = partition.split("/").map((part) =>
    part.slice(part.indexOf("=") + 1).replace(/%([0-9a-f]{2})/gi, (_all, code) => String.fromCharCode(parseInt(code, 16))));
  return keys.map(({ name, type }, i) => (values[i] === NULL_PARTITION
    ? `${quoted(name)} IS NULL`
    : `${quoted(name)} = ${partitionLiteral(type, values[i] ?? "")}`)).join(" AND ");
}

const list = (lines: string[]) => `(\n${lines.map((line) => `  ${line}`).join(",\n")}\n)`;
const properties = (all: Property[]) => list(all.map(({ name, value }) => `${text(name)} = ${text(value ?? "")}`));

const STRUCT = "struct";
const TYPE_PART = /^(?:\s*(\w+)<|[<>,]|[^<>,(]+(?:\([^)]*\))?)/;
// A name can contain ":" and ",", for example "xsi:type". A type has no ":" before its first "<" or ",".
const FIELD_NAME = /^(\s*)(?!>)([^:]*(?::[^<>,:]*)*):/;

/** Quotes the names of nested fields. The catalog gives them without quotes. */
function quotedType(type: string): string {
  const containers: string[] = [];
  let result = "";
  let rest = type;
  while (rest) {
    const [part, container] = TYPE_PART.exec(rest) ?? [rest];
    result += part;
    rest = rest.slice(part.length);
    if (container) containers.push(container.toLowerCase());
    if (part === ">") containers.pop();
    if ((!container && part !== ",") || containers.at(-1) !== STRUCT) continue;
    const [field, space, name] = FIELD_NAME.exec(rest) ?? [""];
    if (!field) continue;
    result += `${space}${quoted(name)}:`;
    rest = rest.slice(field.length);
  }
  return result;
}

function columnLines(columns: Column[]): string {
  return list(columns.map((c) => `${quoted(c.name)} ${c.type && quotedType(c.type)}${c.comment ? ` COMMENT ${text(c.comment)}` : ""}`));
}

/** Tells why the catalog cannot give a complete statement, or gives null. */
export function ddlGap(table: DdlTable): string | null {
  const has = (name: string) => table.parameters.some((p) => p.name === name);
  if (OWN_METADATA_FORMATS.has(table.format ?? "")) {
    return `The catalog does not have the complete definition of this ${table.format} table. Run SHOW CREATE TABLE to read it.`;
  }
  if (table.type === INDEX_TABLE) return "Hive makes this table for an index. Use CREATE INDEX to make it.";
  if (has(STORAGE_HANDLER) || has(SPARK_BUCKETS) || table.skewedColumns.length > 0) {
    return "The app cannot make a complete statement for this type of table. Run SHOW CREATE TABLE to read it.";
  }
  if (!table.columns.length) return "The catalog has no columns for this table, so the app cannot make a complete statement.";
  return null;
}

export function createTable(table: DdlTable): string {
  const parameter = (name: string) => table.parameters.find((p) => p.name === name)?.value;
  const provider = parameter(SPARK_PROVIDER);
  const spark = !!provider && provider.toLowerCase() !== HIVE_PROVIDER;
  const external = table.type === EXTERNAL_TABLE;
  const comment = parameter(COMMENT);
  const kept = table.parameters.filter((p) => !GENERATED_PROPERTIES.has(p.name) && !p.name.startsWith(SPARK_PREFIX));
  const name = `${quoted(table.database)}.${quoted(table.name)}`;
  const parts = [
    `CREATE ${external && !spark ? "EXTERNAL " : ""}TABLE ${name} ` +
      columnLines(spark ? [...table.columns, ...table.partitionKeys] : table.columns),
    ...(spark ? sparkStorage(table, provider, comment) : hiveStorage(table, comment)),
    ...(external && table.location ? [`LOCATION ${text(table.location)}`] : []),
    ...(kept.length > 0 ? [`TBLPROPERTIES ${properties(kept)}`] : []),
  ];
  return `${parts.join("\n")};`;
}

function sparkStorage(table: DdlTable, provider: string, comment?: string | null): string[] {
  const options = table.serdeParameters.filter((p) => !GENERATED_SPARK_OPTIONS.has(p.name));
  return [
    `USING ${provider}`,
    ...(options.length > 0 ? [`OPTIONS ${properties(options)}`] : []),
    ...(comment ? [`COMMENT ${text(comment)}`] : []),
    ...(table.partitionKeys.length > 0 ? [`PARTITIONED BY (${table.partitionKeys.map((c) => quoted(c.name)).join(", ")})`] : []),
  ];
}

function hiveStorage(table: DdlTable, comment?: string | null): string[] {
  const sort = table.sortColumns.map((column) => {
    const end = column.lastIndexOf(" ");
    return `${quoted(column.slice(0, end))} ${column.slice(end + 1)}`;
  });
  const buckets = `CLUSTERED BY (${table.bucketColumns.map(quoted).join(", ")})` +
    `${sort.length > 0 ? ` SORTED BY (${sort.join(", ")})` : ""} INTO ${table.bucketCount} BUCKETS`;
  return [
    ...(comment ? [`COMMENT ${text(comment)}`] : []),
    ...(table.partitionKeys.length > 0 ? [`PARTITIONED BY ${columnLines(table.partitionKeys)}`] : []),
    ...(table.bucketColumns.length > 0 && table.bucketCount ? [buckets] : []),
    ...(table.serde ? [`ROW FORMAT SERDE ${text(table.serde)}`] : []),
    ...(table.serde && table.serdeParameters.length > 0 ? [`WITH SERDEPROPERTIES ${properties(table.serdeParameters)}`] : []),
    ...(table.inputFormat && table.outputFormat
      ? [`STORED AS INPUTFORMAT ${text(table.inputFormat)}\nOUTPUTFORMAT ${text(table.outputFormat)}`] : []),
  ];
}
