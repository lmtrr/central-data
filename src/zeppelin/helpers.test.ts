import { describe, expect, it } from "vitest";
import { glyphIcons, isCollapsed, isExecuting, isTerminal, noteStatus, joinParagraphText, reconcileNote, takeServerText, languageFor, notesTree, parseInterpreter, parseTsv, parseZeppelinDate } from "./helpers";
import type { ZeppelinNoteInfo } from "./types";

const n = (id: string, path: string): ZeppelinNoteInfo => ({ id, name: path, path });

describe("notesTree", () => {
  it("builds a folder tree sorted folders-first", () => {
    const tree = notesTree([n("1", "/b/note"), n("2", "/a/deep/x"), n("3", "/a/y"), n("4", "top")]);
    expect(tree.map((t) => t.name)).toEqual(["a", "b", "top"]);
    expect(tree[0].children.map((t) => t.name)).toEqual(["deep", "y"]);
    expect(tree[0].children[0].children[0].note?.id).toBe("2");
    expect(tree[2].note?.id).toBe("4");
  });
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
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { revAtStart: 1 })).toBe(false);
  });
  it("keeps local text while a save is unsaved", () => {
    expect(takeServerText({ localRev: 2, savedRev: 1 }, { revAtStart: 2 })).toBe(false);
  });
  it("takes the server text when nothing changed locally since the fetch", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { revAtStart: 2 })).toBe(true);
    expect(takeServerText({ localRev: 0, savedRev: 0 }, { revAtStart: 0 })).toBe(true);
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
  it("returns null for junk", () => {
    expect(parseZeppelinDate("not a date")).toBeNull();
    expect(parseZeppelinDate(null)).toBeNull();
  });
});

describe("joinParagraphText", () => {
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
