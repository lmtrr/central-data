// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import FileView from "./FileView";

const preview = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: preview }));

it("reads a page from disk and hides its lookahead row", async () => {
  const schema = [{ name: "id" }];
  preview.mockResolvedValueOnce({ schema, hasMore: true, rows: Array.from({ length: 200 }, (_, i) => [i]) })
    .mockResolvedValueOnce({ schema, hasMore: false, rows: [[200]] });
  const app = render(() => <FileView filePath="result.csv" tabKey="file" />);
  await waitFor(() => expect(app.getByText("200 rows")).toBeTruthy());
  expect(app.queryByText("200")).toBeNull();
  fireEvent.click(app.getByText("Next"));
  await waitFor(() => expect(app.getByText("Page 2")).toBeTruthy());
  expect(preview).toHaveBeenLastCalledWith("file.preview", { path: "result.csv", offset: 200, limit: 200 });
  expect(app.getByText("200")).toBeTruthy();
  expect(app.getByText("Next").hasAttribute("disabled")).toBe(true);
  app.unmount();
});

it("does not apply the sort of a page to a page with different columns", async () => {
  preview.mockResolvedValueOnce({ schema: [{ name: "a" }], hasMore: true, rows: [["x1"], ["x2"]] })
    .mockResolvedValueOnce({ schema: [{ name: "b" }], hasMore: false, rows: [["y"], ["z"]] });
  const app = render(() => <FileView filePath="rows.jsonl" tabKey="pages" />);
  const cells = () => [...app.container.querySelectorAll("tr[data-row] td")].map((cell) => cell.textContent);
  await waitFor(() => expect(cells()).toEqual(["x1", "x2"]));
  const header = app.getByText("a", { selector: "th, th *" });
  fireEvent.click(header);
  fireEvent.click(header);
  await waitFor(() => expect(cells()).toEqual(["x2", "x1"]));
  fireEvent.click(app.getByText("Next"));
  await waitFor(() => expect(cells()).toEqual(["y", "z"]));
  app.unmount();
});

it("starts the next page after the last row of a page that is shorter than the limit", async () => {
  const schema = [{ name: "id" }];
  const pages: Record<number, unknown> = {
    0: { schema, hasMore: true, rows: [["a"], ["b"], ["c"]] },
    3: { schema, hasMore: true, rows: [["d"]] },
    4: { schema, hasMore: false, rows: [["e"]] },
  };
  preview.mockImplementation(async (_, params: { offset: number }) => pages[params.offset]);
  const app = render(() => <FileView filePath="large.parquet" tabKey="short" />);
  for (const [button, cell, page] of [["Refresh", "a", 1], ["Next", "d", 2], ["Next", "e", 3], ["Previous", "d", 2], ["Previous", "a", 1]]) {
    fireEvent.click(button === "Refresh" ? app.getByTitle(button) : app.getByText(button));
    await waitFor(() => expect(app.getByText(cell, { selector: "td, td *" })).toBeTruthy());
    expect(app.getByText(`Page ${page}`)).toBeTruthy();
  }
  app.unmount();
});

it("writes the count of one row in the singular", async () => {
  preview.mockResolvedValueOnce({ schema: [{ name: "id" }], hasMore: false, rows: [["x"]] });
  const app = render(() => <FileView filePath="one.csv" tabKey="one" />);
  await waitFor(() => expect(app.getByText("1 row")).toBeTruthy());
  app.unmount();
});
