import { describe, expect, it } from "vitest";
import { columnWidth, glyphIcons, hasCode, isCollapsed, isExecuting, isTerminal, noteStatus, joinParagraphText, reconcileNote, takeServerText, languageFor, notesTree, outputHeight, parseInterpreter, parseTsv, parseZeppelinDate, withOutputHeight } from "./helpers";
import type { ZeppelinNoteInfo } from "./types";

const n = (id: string, path: string): ZeppelinNoteInfo => ({ id, name: path, path });

describe("notesTree", () => {
  it.each([["/a/b", "/a"], ["/a", "/a/b"]])("shows a note and a folder with the same name: %s, %s", (first, second) => {
    const tree = notesTree([n(first, first), n(second, second)]);
    expect(tree.map((t) => [t.name, t.note?.id, t.children.map((c) => c.note?.id)]))
      .toEqual([["a", undefined, ["/a/b"]], ["a", "/a", []]]);
  });

  it("builds a folder tree sorted folders-first", () => {
    const tree = notesTree([n("1", "/b/note"), n("2", "/a/deep/x"), n("3", "/a/y"), n("4", "top")]);
    expect(tree.map((t) => t.name)).toEqual(["a", "b", "top"]);
    expect(tree[0].children.map((t) => t.name)).toEqual(["deep", "y"]);
    expect(tree[0].children[0].children[0].note?.id).toBe("2");
    expect(tree[2].note?.id).toBe("4");
  });
});

it("puts the note 2 before the note 10", () => {
  const paths = ["/10. Join", "/2. Load", "/1. Start"];
  expect(notesTree(paths.map((path) => ({ id: path, path, name: path.slice(1) }))).map((n) => n.name)).toEqual(["1. Start", "2. Load", "10. Join"]);
});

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

it("offers Run for a fresh READY cell and Cancel only during execution", () => {
  for (const status of ["READY", "FINISHED", "ERROR", "ABORT", null]) expect(isExecuting(status)).toBe(false);
  for (const status of ["PENDING", "RUNNING"]) expect(isExecuting(status)).toBe(true);
});

describe("isTerminal", () => {
  it("is true only for finished states", () => {
    expect(isTerminal("FINISHED")).toBe(true);
    expect(isTerminal("error")).toBe(true);
    expect(isTerminal("ABORT")).toBe(true);
    expect(isTerminal("RUNNING")).toBe(false);
    expect(isTerminal("PENDING")).toBe(false);
    expect(isTerminal(null)).toBe(false);
  });
});

describe("parseTsv", () => {
  it("preserves empty single-column rows without counting the final line break", () => {
    expect(parseTsv("value\r\n\r\nx\r\n\r\n").rows).toEqual([[""], ["x"], [""]]);
  });
  it("parses a header row and tab-separated rows", () => {
    const t = parseTsv("name\tcnt\na\t1\nb\t2\n");
    expect(t.headers).toEqual(["name", "cnt"]);
    expect(t.rows).toEqual([["a", "1"], ["b", "2"]]);
  });
  it("returns an empty table for empty input", () => {
    expect(parseTsv("")).toEqual({ headers: [], rows: [] });
  });
  it("preserves blank rows, trailing fields and literal carriage returns", () => {
    expect(parseTsv("a\tb\r\n1\t\r\n\n\t2\n3\tend\r")).toEqual({
      headers: ["a", "b"], rows: [["1", ""], [""], ["", "2"], ["3", "end\r"]],
    });
  });
});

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

describe("glyphIcons", () => {
  it("maps each paragraph status to a state icon and a hover icon", () => {
    expect(glyphIcons("FINISHED")).toEqual({ state: "check", hover: "play" });
    expect(glyphIcons("ERROR")).toEqual({ state: "x", hover: "play" });
    expect(glyphIcons("RUNNING")).toEqual({ state: "spin", hover: "stop" });
    expect(glyphIcons("PENDING")).toEqual({ state: "clock", hover: null });
    expect(glyphIcons("READY")).toEqual({ state: "play", hover: null });
    expect(glyphIcons(undefined)).toEqual({ state: "play", hover: null });
  });
});

describe("reconcileNote", () => {
  const p = (id: string, extra: Record<string, unknown> = {}) => ({ id, ...extra }) as never;
  it("drops removed, adds new, keeps server order, updates status, keeps dirty text", () => {
    const local = [
      p("a", { status: "READY", text: "local a" }),
      p("b", { status: "READY", text: "local b" }),
      p("gone", { status: "READY" }),
    ];
    const server = [
      p("b", { status: "FINISHED", text: "server b" }),
      p("new", { status: "READY", text: "server new" }),
      p("a", { status: "RUNNING", text: "server a" }),
    ];
    const out = reconcileNote(local, server, new Set(["a"]));
    expect(out.map((x) => x.id)).toEqual(["b", "new", "a"]);
    expect(out[0].status).toBe("FINISHED");
    expect(out[0].text).toBe("server b");
    expect(out[2].status).toBe("RUNNING");
    expect(out[2].text).toBe("local a");
  });
});

describe("noteStatus", () => {
  const j = (status: string, progress?: string) => ({ id: "x", status, progress }) as never;
  it("reports running from the flag or running paragraphs, with progress", () => {
    expect(noteStatus([j("FINISHED"), j("RUNNING", "45"), j("READY")], false))
      .toEqual({ running: true, runningCount: 1, total: 3, errorIndex: -1, progress: 45 });
    expect(noteStatus([j("FINISHED")], true).running).toBe(true);
    expect(noteStatus([j("FINISHED")], false).running).toBe(false);
  });
  it("reports the first error in server order when idle", () => {
    const s = noteStatus([j("FINISHED"), j("ERROR"), j("ERROR")], false);
    expect(s.errorIndex).toBe(1);
  });
});

describe("takeServerText", () => {
  it("keeps local text when a local edit happened after the fetch started", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 1, savedRev: 1 })).toBe(false);
  });
  it("keeps local text while a save is unsaved", () => {
    expect(takeServerText({ localRev: 2, savedRev: 1 }, { localRev: 2, savedRev: 1 })).toBe(false);
  });
  it("keeps local text when a save completed after the fetch started", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 2, savedRev: 1 })).toBe(false);
  });
  it("takes the server text when nothing changed locally since the fetch", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 2, savedRev: 2 })).toBe(true);
    expect(takeServerText({ localRev: 0, savedRev: 0 }, { localRev: 0, savedRev: 0 })).toBe(true);
  });
});

describe("parseZeppelinDate", () => {
  it("parses the Zeppelin string form", () => {
    const ms = parseZeppelinDate("Dec 3, 2026, 2:32:21 PM");
    expect(ms).not.toBeNull();
    const d = new Date(ms!);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(3);
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(32);
    expect(d.getSeconds()).toBe(21);
  });
  it("handles AM and noon/midnight", () => {
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 AM")!).getHours()).toBe(0);
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 PM")!).getHours()).toBe(12);
  });
  it("gives the same time for the note format and the job format in each time zone", () => {
    const note = parseZeppelinDate("Dec 23, 2026, 2:03:54\u202fPM");
    expect(note).toBe(new Date(2026, 11, 23, 14, 3, 54).getTime());
    for (const zone of ["ICT", "UTC", "GMT+07:00"]) expect(parseZeppelinDate(`Wed Dec 23 14:03:54 ${zone} 2026`)).toBe(note);
  });

  it("gives the clock of the server for the live format and the sidecar format", () => {
    const clock = new Date(2026, 11, 23, 14, 3, 54).getTime();
    for (const zone of ["", "Z", "+0000", "+0900"]) expect(parseZeppelinDate(`2026-12-23T14:03:54${zone}`)).toBe(clock);
  });

  it("returns null for junk", () => {
    expect(parseZeppelinDate("not a date")).toBeNull();
    expect(parseZeppelinDate(null)).toBeNull();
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

describe("isCollapsed", () => {
  it("needs both hides", () => {
    expect(isCollapsed({ editorHide: true, tableHide: true })).toBe(true);
    expect(isCollapsed({ editorHide: true })).toBe(false);
    expect(isCollapsed({})).toBe(false);
    expect(isCollapsed(undefined)).toBe(false);
  });
});

describe("columnWidth", () => {
  it.each([[6, 6], ["4", 4], [12.0, 12], ["3.0", 3]])("reads %j as %i columns", (colWidth, columns) => {
    expect(columnWidth({ colWidth })).toBe(columns);
  });

  it.each([undefined, null, "", "wide", 0, -2, 13, NaN])("gives a full width for %j", (colWidth) => {
    expect(columnWidth({ colWidth } as never)).toBe(12);
  });
});

describe("output height", () => {
  it("reads the object form and the array form", () => {
    expect(outputHeight({ results: { "1": { graph: { height: 420 } } } }, 1, "TABLE")).toBe(420);
    expect(outputHeight({ results: [{}, { graph: { height: "250.0" } }] }, 1, "TABLE")).toBe(250);
  });

  it.each([300, "300", undefined, null, "tall", 0, -5])("gives an automatic height for %j", (height) => {
    expect(outputHeight({ results: { "0": { graph: { height } } } } as never, 0, "TABLE")).toBeUndefined();
    expect(outputHeight({ results: { "0": { textHeight: height } } } as never, 0, "TEXT")).toBeUndefined();
  });

  it.each(["TEXT", "HTML", undefined])("reads only the text height for the type %s", (type) => {
    expect(outputHeight({ results: { "0": { graph: { height: 420 } } } }, 0, type)).toBeUndefined();
    expect(outputHeight({ results: [{ graph: { height: 420 }, textHeight: 250 }] }, 0, type)).toBe(250);
  });

  it.each(["TEXT", "HTML", undefined])("writes the text height and keeps the graph for the type %s", (type) => {
    const output = { graph: { mode: "table", height: 420 }, helium: { a: 1 } };
    expect(withOutputHeight({ results: { "0": output } }, 0, 500, type).results).toEqual({ "0": { ...output, textHeight: 500 } });
    expect(withOutputHeight({ results: [output] }, 1, 500, type).results).toEqual([output, { textHeight: 500 }]);
  });

  it("changes one output of the object form and keeps all other fields", () => {
    const config = {
      colWidth: 6, fontSize: 9,
      results: { "0": { graph: { mode: "table", height: 300 }, helium: { a: 1 } }, "1": { graph: { mode: "pieChart" } } },
    };
    expect(withOutputHeight(config, 0, 500, "TABLE")).toEqual({
      ...config,
      results: { ...config.results, "0": { graph: { mode: "table", height: 500 }, helium: { a: 1 } } },
    });
  });

  it("keeps the array form and fills the outputs before a new one", () => {
    const first = { graph: { mode: "table" }, helium: {} };
    expect(withOutputHeight({ results: [first] }, 2, 500, "TABLE").results).toEqual([first, {}, { graph: { height: 500 } }]);
  });

  it("starts from a config without results", () => {
    expect(withOutputHeight({ enabled: true }, 1, 90, "TABLE")).toEqual({ enabled: true, results: { "1": { graph: { height: 90 } } } });
  });
});
