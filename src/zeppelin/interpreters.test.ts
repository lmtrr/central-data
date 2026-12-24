import { expect, it } from "vitest";
import { changesWithDefault, fullInterpreterName, interpreterResolver, resolveInterpreter, withInterpreter } from "./interpreters";

const GROUPS = [
  { id: "spark", name: "spark", interpreters: ["spark", "sql"] },
  { id: "sh", name: "sh", interpreters: ["sh", "terminal"] },
];

it("gives the written name before the groups are known", () => {
  expect(resolveInterpreter("%sql\nselect 1", "spark", null)).toBe("sql");
});

it("keeps the letter case, because Zeppelin does not find a name with another case", () => {
  expect(resolveInterpreter("%SQL\nselect 1", "spark", GROUPS)).toBe("SQL");
});

it("gives no name when the cell and the note have none", () => {
  expect(resolveInterpreter("select 1", undefined, GROUPS)).toBeNull();
});

it("gives the first interpreter of a group for the name of the group", () => {
  expect(fullInterpreterName("sh", GROUPS)).toBe("sh.sh");
  expect(fullInterpreterName("sh.terminal", GROUPS)).toBe("sh.terminal");
});

it("does not change a cell without an interpreter when the user chooses the note default", () => {
  expect(withInterpreter("select 1", null)).toBe("select 1");
});

it.each([
  ["%sql\nselect 1", "spark.sql", "sql"],
  ["val x = 1", "spark.spark", "spark"],
])("gives the full name for %j when the groups are known, and else the written name", (text, full, written) => {
  expect(interpreterResolver("spark", GROUPS)(text)).toBe(full);
  expect(interpreterResolver("spark", null)(text)).toBe(written);
});

it.each([
  ["%spark\n1", false],
  ["%sql\nselect 1", true],
  ["val x = 1", true],
])("tells if %j runs with another interpreter after a change of the default", (text, changes) => {
  expect(changesWithDefault(text, "spark", "sh", GROUPS)).toBe(changes);
});
