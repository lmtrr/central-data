import { describe, expect, it } from "vitest";
import { languageFor } from "./languages";

describe("languageFor", () => {
  it.each([
    ["spark", "scala"], ["spark.spark", "scala"], ["flink", "scala"], ["scala", "scala"],
    ["pyspark", "python"], ["spark.pyspark", "python"], ["python", "python"], ["ipython", "python"], ["flink.pyflink", "python"],
    ["sql", "sql"], ["spark.sql", "sql"], ["flink.ssql", "sql"], ["flink.bsql", "sql"], ["jdbc", "sql"], ["hive", "sql"],
    ["md", "markdown"], ["sh", "shell"],
    ["python.ipython", "python"], ["python.sql", "sql"],
    ["r", "plain"], ["angular", "plain"], [null, "plain"], [undefined, "plain"],
  ])("maps %s to %s", (interpreter, expected) => {
    expect(languageFor(interpreter)).toBe(expected);
  });
});
