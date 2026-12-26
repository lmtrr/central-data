import { describe, expect, it } from "vitest";
import { hasCode, joinParagraphText, parseInterpreter } from "./directive";
import { languageFor } from "./languages";

describe("parseInterpreter", () => {
  it("reads the % directive on the first line", () => {
    expect(parseInterpreter("%spark\nval x = 1")).toBe("spark");
    expect(parseInterpreter("  %sql\nselect 1")).toBe("sql");
    expect(parseInterpreter("%spark.pyspark\nprint(1)")).toBe("spark.pyspark");
    expect(parseInterpreter("%flink.ssql(type=update)\nselect 1")).toBe("flink.ssql");
    expect(parseInterpreter("plain code")).toBeNull();
    expect(parseInterpreter("")).toBeNull();
    expect(parseInterpreter(null)).toBeNull();
  });
});

it("reads an interpreter name with a hyphen", () => {
  expect(parseInterpreter("%spark-prod.pyspark\nx")).toBe("spark-prod.pyspark");
  expect(["%spark-prod", "%spark-prod.pyspark"].map((text) => languageFor(parseInterpreter(text)))).toEqual(["scala", "python"]);
});

it.each([
  ["", false], ["  \n", false], ["%md", false], ["%spark.sql()\n ", false],
  ["%md text", true], ["%sh(a=\"x\") ls", true], ["1 + 1", true], ["%r.shiny(type=run)", true],
])("tells if Zeppelin runs the cell %j: %s", (text, runs) => expect(hasCode(text)).toBe(runs));

it("runs an empty cell of an interpreter that accepts one", () => {
  expect(hasCode("", { checkEmpty: false })).toBe(true);
});

describe("joinParagraphText", () => {
  it("keeps one directive when both cells use the same interpreter", () => {
    expect(joinParagraphText("%spark\nval a = 1", "%spark\nval b = 2")).toBe("%spark\nval a = 1\nval b = 2");
    expect(joinParagraphText("%sh ls", " %SH pwd")).toBe("%sh ls\npwd");
    expect(joinParagraphText("val a = 1", "%spark\nval b = 2", "spark")).toBe("val a = 1\nval b = 2");
  });

  it("compares the full interpreter name when it has a hyphen", () => {
    expect(joinParagraphText("%spark-prod\nval a = 1", "%spark-prod\nval b = 2")).toBe("%spark-prod\nval a = 1\nval b = 2");
    expect(joinParagraphText("%jdbc-pg\nselect 1", "%jdbc-mysql\nselect 2")).toBeNull();
  });

  it("joins an empty cell with a cell of another interpreter", () => {
    expect(joinParagraphText("%md\n# title", "", "spark")).toBe("%md\n# title");
    expect(joinParagraphText(" \n", "%md\n# title", "spark")).toBe("%md\n# title");
  });

  it("refuses cells that use different interpreters or interpreter options", () => {
    expect(joinParagraphText("%spark\na", "%md\nb")).toBeNull();
    expect(joinParagraphText("%spark(pool=x)\na", "%spark\nb")).toBeNull();
    expect(joinParagraphText("%md\na", "b", "spark")).toBeNull();
    expect(joinParagraphText("a", "%md\nb")).toBeNull();
  });

  it("joins with a single newline", () => {
    expect(joinParagraphText("a\n\n", "\nb")).toBe("a\nb");
    expect(joinParagraphText("a", "b")).toBe("a\nb");
  });
});
