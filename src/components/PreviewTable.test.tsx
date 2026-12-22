// @vitest-environment jsdom
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import PreviewTable, { type PreviewResult } from "./PreviewTable";

afterEach(cleanup);

const show = (preview: PreviewResult) =>
  render(() => <PreviewTable tableKey="preview" preview={preview} loading={false} error={null} onRetry={() => {}} />);

it("shows the note above the table", () => {
  const note = "The first row group has 130 MB.";
  const app = show({ schema: [{ name: "id" }], rows: [], note });
  const shown = app.getByText(note);
  expect(shown.closest(".console-note.info")).toBeTruthy();
  const table = app.container.querySelector("table")!;
  expect(shown.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("gives two equal rows different keys", () => {
  const app = show({ schema: [{ name: "id" }], rows: [[1], [1]] });
  const keys = [...app.container.querySelectorAll("tr[data-row]")].map((row) => row.getAttribute("data-row"));
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);
});
