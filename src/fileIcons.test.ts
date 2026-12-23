import { expect, it } from "vitest";
import { fileKind } from "./fileIcons";

it.each([
  ["part-0000.snappy.parquet", "table"],
  ["DATA.CSV", "table"],
  ["driver.log", "text"],
  ["config.json", "text"],
  ["plot.png", "image"],
  ["data.csv.gz", "archive"],
  ["_SUCCESS", "other"],
  [".log", "other"],
  ["a.constructor", "other"],
])("finds the kind of the file %s", (name, kind) => {
  expect(fileKind(name)).toBe(kind);
});
