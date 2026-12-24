import { expect, it } from "vitest";
import { fullInterpreterName, resolveInterpreter, withInterpreter } from "./interpreters";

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
