// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { acceptCompletion, selectedCompletion, startCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { baseExtensions, cellActions } from "../../editor/kit";
import { setState } from "../../store";
import TemplatePanel from "./TemplatePanel";
import { parseInterpreter } from "../../zeppelin/directive";

afterEach(() => { cleanup(); setState({ settings: {} }); });

it("saves, expands, edits and deletes a custom template", async () => {
  const { getByLabelText, getByText, queryByText } = render(() => <TemplatePanel close={vi.fn()} />);
  const input = (name: string, value: string) => fireEvent.input(getByLabelText(name), { target: { value } });
  const select = () => fireEvent.change(getByLabelText("Saved templates"), { target: { value: "0" } });
  input("Template code", "SELECT ${1:id} FROM ${2:source}");
  input("Shortcut", "zselect");
  expect((getByText("Save template") as HTMLButtonElement).disabled).toBe(true);
  input("Shortcut", "zmine");
  fireEvent.click(getByText("Save template"));
  const view = new EditorView({ doc: "zmine", parent: document.body, selection: { anchor: 5 },
    extensions: [baseExtensions, cellActions(text => parseInterpreter(text) ?? "sql")] });
  try {
    view.focus();
    startCompletion(view);
    await vi.waitFor(() => expect(selectedCompletion(view.state)?.label).toBe("zmine"));
    await vi.waitFor(() => expect(acceptCompletion(view)).toBe(true));
    expect(view.state.doc.toString()).toBe("SELECT id FROM source");
  } finally { view.destroy(); }
  select();
  input("Shortcut", "znew");
  fireEvent.click(getByText("Save template"));
  expect(queryByText("spark.sql: zmine")).toBeNull();
  expect(getByText("spark.sql: znew")).toBeTruthy();
  select();
  fireEvent.click(getByText("Delete template"));
  expect(queryByText("spark.sql: znew")).toBeNull();
});
