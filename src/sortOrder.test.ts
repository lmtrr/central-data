import { expect, it } from "vitest";
import { compareSortKeys, sortKey } from "./sortOrder";

const sorted = (values: string[]) =>
  values.map(sortKey).map((key, i) => ({ key, value: values[i] })).sort((a, b) => compareSortKeys(a.key, b.key)).map(({ value }) => value);

it.each([
  ["times with fractions of different lengths", [
    "2024-01-02", "2024-01-02 10:00:00", "2024-01-02 10:00:00.250001", "2024-01-02 10:00:00.5", "2024-01-02 10:00:00.75", "2024-01-02 10:00:01",
  ]],
  ["times with a time zone", ["2024-01-02T10:00:00Z", "2024-01-02T10:00:00.250001Z", "2024-01-02T10:00:00.500Z", "2024-01-02T10:00:01Z"]],
  ["times without a date", ["09:00:00.5", "10:00:00", "10:00:00.25", "10:00:00.5"]],
  ["infinite values around the numbers", ["", "-Infinity", "-1e308", "0", "5", "Infinity", "NaN"]],
  ["large integers by each digit", ["-9007199254740993", "-9007199254740992", "9007199254740992", "9007199254740993", "+9007199254740994"]],
  ["rounded numbers before the integers that they are equal to", ["9007199254740992.0", "9007199254740992", "9007199254740993", "9007199254740996"]],
  ["names with a number", ["part-2", "part-2.5", "part-2.10", "part-10"]],
])("sorts %s", (_name, expected) => {
  expect(sorted([...expected].reverse())).toEqual(expected);
});
