// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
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

function sorted(values: unknown[], direction: string): string[] {
  const app = show({ schema: [{ name: "v" }], rows: values.map((v) => [v]) });
  const header = app.container.querySelector("th")!;
  for (let i = 0; i < 3 && header.getAttribute("aria-sort") !== direction; i++) fireEvent.click(header);
  return [...app.container.querySelectorAll("tr[data-row]")].map((row) => row.querySelector("td")!.textContent!);
}

it.each([
  ["a few numbers", ["10", "9", "100", "2"], ["2", "9", "10", "100"]],
  ["many decimals", ["-3.20", "5.00", "-10.00", "1.5", "1.25", "0", "20", "7", "8", "9", "11", "12"],
    ["-10.00", "-3.20", "0", "1.25", "1.5", "5.00", "7", "8", "9", "11", "12", "20"]],
  ["words with empty cells", ["d", null, "b", null, "a", "c"], ["—", "—", "a", "b", "c", "d"]],
  ["names with numbers", ["part-10", "part-2", "Zeta", "alpha"], ["alpha", "part-2", "part-10", "Zeta"]],
])("sorts %s by value in both directions", (_name, values, expected) => {
  expect(sorted(values, "ascending")).toEqual(expected);
  cleanup();
  expect(sorted(values, "descending")).toEqual([...expected].reverse());
});
