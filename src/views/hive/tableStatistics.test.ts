import { expect, it } from "vitest";
import { tableStatistics } from "./tableStatistics";

const statistics = (parameters: Record<string, string>, partitioned = false) =>
  tableStatistics(Object.entries(parameters).map(([name, value]) => ({ name, value })), partitioned);

it("reads the statistics that Hive, Spark or a Glue crawler wrote", () => {
  expect(statistics({ numRows: "1200", totalSize: "2048", numFiles: "3" })).toEqual({ rows: 1200, bytes: 2048, files: 3 });
  expect(statistics({ "spark.sql.statistics.numRows": "7", "spark.sql.statistics.totalSize": "9" })).toEqual({ rows: 7, bytes: 9 });
  expect(statistics({ recordCount: "5", sizeKey: "6", objectCount: "2" })).toEqual({ rows: 5, bytes: 6, files: 2 });
});

it("gives no value that is unknown, or that Hive does not add up for a table with partitions", () => {
  expect(statistics({ numRows: "-1", totalSize: "x" })).toEqual({});
  expect(statistics({ numRows: "0", totalSize: "0", "spark.sql.statistics.totalSize": "9" }, true)).toEqual({ bytes: 9 });
});
