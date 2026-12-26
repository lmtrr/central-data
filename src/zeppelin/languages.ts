

const LANGUAGE_BY_INTERPRETER: Record<string, string> = {
  spark: "scala", "spark.spark": "scala", flink: "scala", scala: "scala",
  pyspark: "python", "spark.pyspark": "python", python: "python", ipython: "python", "flink.pyflink": "python",
  sql: "sql", "spark.sql": "sql", "flink.ssql": "sql", "flink.bsql": "sql", jdbc: "sql", hive: "sql",
  md: "markdown",
  sh: "shell",
};

export function languageFor(interpreter: string | null | undefined): string {
  const name = (interpreter ?? "").toLowerCase();
  const shortName = name.slice(name.lastIndexOf(".") + 1);
  const baseName = shortName.split("-")[0];
  return LANGUAGE_BY_INTERPRETER[name] ?? LANGUAGE_BY_INTERPRETER[shortName] ?? LANGUAGE_BY_INTERPRETER[baseName] ?? "plain";
}
