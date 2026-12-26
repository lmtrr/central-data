interface Parameter { name: string; value: string | null }

export interface TableStatistics { rows?: number; bytes?: number; files?: number }

// Hive does not add up the values of the partitions, so these can be 0 for a full table with partitions.
const HIVE_NAMES = { rows: "numRows", bytes: "totalSize", files: "numFiles" };
const SPARK_NAMES = { rows: "spark.sql.statistics.numRows", bytes: "spark.sql.statistics.totalSize", files: undefined };
const GLUE_CRAWLER_NAMES = { rows: "recordCount", bytes: "sizeKey", files: "objectCount" };
const WHOLE_NUMBER = /^\d+$/;

export function tableStatistics(parameters: Parameter[], partitioned: boolean): TableStatistics {
  const sources = [...(partitioned ? [] : [HIVE_NAMES]), SPARK_NAMES, GLUE_CRAWLER_NAMES];
  const read = (field: keyof TableStatistics) => {
    const values = sources.map((names) => parameters.find((p) => p.name === names[field])?.value ?? "");
    const known = values.find((value) => WHOLE_NUMBER.test(value));
    return known === undefined ? {} : { [field]: Number(known) };
  };
  return { ...read("rows"), ...read("bytes"), ...read("files") };
}
