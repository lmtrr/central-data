// @vitest-environment jsdom
import { openSearchPanel } from "@codemirror/search";
import { expect, it } from "vitest";
import { baseExtensions, EditorState, EditorView } from "./kit";

it("shows the texts of the find panel in sentence case", () => {
  const view = new EditorView({ state: EditorState.create({ doc: "select 1", extensions: baseExtensions }), parent: document.body });
  openSearchPanel(view);
  const texts = [...view.dom.querySelectorAll(".cm-search button:not([name=close]), .cm-search label")].map((e) => e.textContent);
  expect(texts).toEqual(["Next", "Previous", "All", "Match case", "Regular expression", "Whole word", "Replace", "Replace all"]);
  view.destroy();
});
