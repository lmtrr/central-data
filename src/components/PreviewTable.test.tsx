// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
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

const page = (names: string[], rows: unknown[][]): PreviewResult => ({ schema: names.map((name) => ({ name })), rows });

function showPages(first: PreviewResult) {
  const [preview, setPreview] = createSignal(first);
  const app = render(() => (
    <PreviewTable tableKey="pages" preview={preview()} loading={false} error={null} onRetry={() => {}} />
  ));
  const firstCells = () => [...app.container.querySelectorAll("tr[data-row]")].map((row) => row.querySelector("td")!.textContent);
  const header = (name: string) => [...app.container.querySelectorAll("th")].find((th) => th.textContent!.includes(name))!;
  function sortAscending(name: string) {
    for (let i = 0; i < 3 && header(name).getAttribute("aria-sort") !== "ascending"; i++) fireEvent.click(header(name));
  }
  function hide(name: string) {
    fireEvent.click(app.getByTitle("Columns"));
    fireEvent.click(app.getByLabelText(name));
    fireEvent.click(app.getByTitle("Columns"));
  }
  return { app, setPreview, header, firstCells, sortAscending, hide };
}

it("keeps the sort, the hidden columns and the widest columns when a page has more or fewer columns at the end", () => {
  const view = showPages(page(["id", "city"], [[2, "x"], [1, "y"]]));
  const table = view.app.container.querySelector("table");
  view.sortAscending("id");
  view.hide("city");
  view.setPreview(page(["id", "city", "extra"], [[4, "x", "e"], [3, "y", "f"]]));
  expect(view.header("extra")).toBeTruthy();
  expect(view.header("city")).toBeUndefined();
  expect(view.firstCells()).toEqual(["3", "4"]);
  view.setPreview(page(["id", "city"], [[2, "x"], [1, "y"]]));
  expect(view.header("extra")).toBeTruthy();
  expect(view.header("city")).toBeUndefined();
  expect(view.firstCells()).toEqual(["1", "2"]);
  expect(view.app.container.querySelector("table")).toBe(table);
});

it("makes a new table without the old sort for different columns", () => {
  const view = showPages(page(["id", "city"], [[2, "x"], [1, "y"]]));
  view.sortAscending("id");
  view.setPreview(page(["id", "name"], [[2, "x"], [1, "y"]]));
  expect(view.header("city")).toBeUndefined();
  expect(view.firstCells()).toEqual(["2", "1"]);
});

it("does not use the empty table before the first page for the columns of that page", () => {
  const view = showPages({});
  const empty = view.app.container.querySelector("table");
  view.setPreview(page(["id"], [[1]]));
  expect(view.app.container.querySelector("table")).not.toBe(empty);
});

it("keeps the column widths on the next page and sizes only the new columns from it", () => {
  const view = showPages(page(["id", "city", "end"], [[1, "x".repeat(20), ""]]));
  const width = (name: string) => view.header(name).style.width;
  expect([width("id"), width("city")]).toEqual(["80px", "168px"]);
  view.setPreview(page(["id", "city", "end", "extra", "last"], [["9".repeat(30), "y", "", { a: "z".repeat(12) }, ""]]));
  expect([width("id"), width("city"), width("extra")]).toEqual(["80px", "168px", "168px"]);
});

it("shows no button for the columns when an error leaves no columns", () => {
  const app = render(() => <PreviewTable tableKey="preview" preview={null} loading={false} error="Broken file" onRetry={() => {}} />);
  expect(app.getByText("Broken file")).toBeTruthy();
  expect(app.container.querySelector("th")).toBeNull();
});
