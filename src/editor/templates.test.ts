// @vitest-environment jsdom
import { acceptCompletion, currentCompletions, selectedCompletion, startCompletion } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { baseExtensions, cellActions, languageExtension } from "./kit";
import { interpreterCompletion } from "../zeppelin/interpreterCompletion";
import { parseInterpreter } from "../zeppelin/directive";
import { interpreterResolver } from "../zeppelin/interpreters";
import { setState } from "../store";
import { saveTemplates } from "./templates";

const GROUPS = [
  { id: "spark3", name: "spark3", interpreters: ["spark", "sql", "pyspark"] },
  { id: "python", name: "python", interpreters: ["python"] },
  { id: "hive", name: "hive", interpreters: ["sql"] },
];

let view: EditorView;
afterEach(() => { view?.destroy(); setState("settings", {}); });

async function open(doc: string, interpreter: string) {
  view = new EditorView({
    doc, parent: document.body, selection: { anchor: doc.length },
    extensions: [cellActions(text => parseInterpreter(text) ?? interpreter), baseExtensions, await languageExtension(interpreter)],
  });
  view.focus();
  startCompletion(view);
}

async function accept(label: string) {
  await vi.waitFor(() => expect(selectedCompletion(view.state)?.label).toBe(label));
  await vi.waitFor(() => expect(acceptCompletion(view)).toBe(true));
}

function tab(shiftKey = false) {
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }));
}

it("offers templates while typing without a remote request and uses the current directive", async () => {
  const complete = vi.fn();
  const remote = EditorState.languageData.of(() => [{ autocomplete: interpreterCompletion(complete) }]);
  const doc = "%spark.pyspark\n";
  view = new EditorView({
    doc, parent: document.body, selection: { anchor: doc.length },
    extensions: [remote, cellActions(text => parseInterpreter(text) ?? "spark"), baseExtensions, await languageExtension("pyspark")],
  });
  view.focus();
  view.dispatch({ ...view.state.replaceSelection("z"), userEvent: "input.type" });
  await vi.waitFor(() => {
    const labels = currentCompletions(view.state).filter(c => c.section === "Cell templates").map(c => c.label);
    expect(labels.sort()).toEqual(["zgroup", "zread", "zshow", "zview"]);
  });
  expect(complete).not.toHaveBeenCalled();
});

it("links SQL keys, preserves the directive and moves through fields with Tab", async () => {
  await open("%spark.sql zgroup", "spark.sql");
  await accept("zgroup");
  expect(view.state.selection.ranges).toHaveLength(2);
  view.dispatch(view.state.replaceSelection("region"));
  expect(view.state.doc.toString()).toBe("%spark.sql SELECT region, COUNT(*) AS row_count\nFROM table_name\nGROUP BY region");
  tab();
  const { from, to } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe("table_name");
  tab(true);
  expect(view.state.selection.ranges).toHaveLength(2);
});

it.each([
  ["spark", "zread", 'val df = spark.table("database.table")'],
  ["spark.pyspark", "zread", 'df = spark.table("database.table")'],
  ["spark.pyspark", "zshow", "df.show(20, False)"],
  ["scala", "zshow", "df.show(20, false)"],
  ["spark.sql", "zselect", "SELECT *\nFROM table_name\nLIMIT 20"],
])("expands %s %s and undoes only the snippet", async (interpreter, label, expected) => {
  await open(label, interpreter);
  await accept(label);
  expect(view.state.doc.toString()).toBe(expected);
  undo(view);
  expect(view.state.doc.toString()).toBe(label);
});

it.each(["df.zshow", "# zshow", 's = """\nzshow'])("does not offer templates inside %s", async doc => {
  await open(doc, "pyspark");
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(currentCompletions(view.state).some(c => c.section === "Cell templates")).toBe(false);
});

it.each([
  ["%spark3.pyspark", "pyspark", ["zgroup", "zmine", "zread", "zshow", "zview"]],
  ["%spark3", "spark", ["zgroup", "zmine", "zread", "zshow", "zview"]],
  ["%hive", "spark.sql", ["zcte", "zgroup", "zmine", "zselect"]],
  ["%python", "pyspark", []],
])("offers the templates for %s, and the saved %s templates", async (directive, language, expected) => {
  saveTemplates([{ language, label: "zmine", code: "mine" }]);
  const doc = `${directive}\nz`;
  view = new EditorView({
    doc, parent: document.body, selection: { anchor: doc.length },
    extensions: [cellActions(interpreterResolver("hive", GROUPS)), baseExtensions],
  });
  view.focus();
  startCompletion(view);
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(currentCompletions(view.state).map(c => c.label).sort()).toEqual(expected);
});
