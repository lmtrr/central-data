// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import SavedTables from "./SavedTables";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const mount = () => render(() => <SavedTables conn={{ id: "c", name: "Test", type: "zeppelin", authType: "none" }}
  note={{ id: "n", name: "Sales" }} close={vi.fn()} />);

it("loads a single result page at a time and releases every table on close", async () => {
  const table = { id: 2, headers: ["id"], pages: 2, cell: 1, total: 101 };
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table, { ...table, id: 3 }])
    .mockResolvedValueOnce("001").mockResolvedValueOnce("101");
  const app = mount();
  await app.findByText("001");
  fireEvent.click(app.getByText("Next"));
  await app.findByText("101");
  expect(invoke).toHaveBeenLastCalledWith("result_page", { id: 2, page: 1 });
  app.unmount();
  for (const id of [2, 3]) expect(invoke).toHaveBeenCalledWith("close_result", { id });
});

it("filters the entire snapshot and resets the page after no matches", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 1, headers: ["id"], pages: 2, cell: 1, total: 101 }])
    .mockResolvedValueOnce("001").mockResolvedValueOnce({ pages: 0, matches: 0 })
    .mockResolvedValueOnce({ pages: 2, matches: 101 }).mockResolvedValueOnce("001");
  const app = mount();
  await app.findByText("001");
  fireEvent.input(app.getByLabelText("Filter all pages"), { target: { value: "none" } });
  fireEvent.click(app.getByText("Apply"));
  await app.findByText(/No matches/);
  expect(app.getByText("0 of 101 rows")).toBeTruthy();
  expect((app.getByText("Last") as HTMLButtonElement).disabled).toBe(true);
  expect(app.queryByText("001")).toBeNull();
  fireEvent.click(app.getByText("Reset"));
  await app.findByText("001");
  expect(app.getByText("101 of 101 rows")).toBeTruthy();
  app.unmount();
});

it("jumps to the last page and ignores out-of-range page numbers", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 8, headers: ["n"], pages: 100000, cell: 2, total: 10000000 }])
    .mockResolvedValueOnce("first").mockResolvedValueOnce("last");
  const app = mount();
  await app.findByText("first");
  const input = app.getByLabelText("Saved result page");
  fireEvent.change(input, { target: { value: "100001" } });
  expect(invoke).toHaveBeenCalledTimes(2);
  fireEvent.change(input, { target: { value: "100000" } });
  await app.findByText("last");
  expect(invoke).toHaveBeenLastCalledWith("result_page", { id: 8, page: 99999 });
  app.unmount();
});

const table = { id: 4, headers: ["name", "amount"], pages: 3, total: 201, cell: 1 };

it("uses text by default and explains precision and invalid values for numeric sort", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("b\t2");
  const app = mount();
  await app.findByText("10");
  const numeric = app.getByLabelText("Numeric sort") as HTMLInputElement;
  expect(numeric.checked).toBe(false);
  fireEvent.change(app.getByLabelText("Sort column"), { target: { value: "1" } });
  fireEvent.click(numeric);
  expect(app.getByText(/64-bit floating point can round values.*invalid numbers sort last/)).toBeTruthy();
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("2");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    column: 1, options: { numeric: true, filterColumn: null },
  }));
  app.unmount();
});

it("shows the selected column match count and clears the column on reset", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 1, matches: 1 }).mockResolvedValueOnce("b\t2")
    .mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("a\t10");
  const app = mount();
  await app.findByText("201 of 201 rows");
  fireEvent.change(app.getByLabelText("Filter column"), { target: { value: "0" } });
  fireEvent.input(app.getByLabelText("Filter all pages"), { target: { value: "b" } });
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("1 of 201 rows");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    filter: "b", options: { numeric: false, filterColumn: 0 },
  }));
  fireEvent.click(app.getByText("Reset"));
  await app.findByText("201 of 201 rows");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    filter: "", options: { numeric: false, filterColumn: null },
  }));
  app.unmount();
});

it("moves directly between the first and last pages", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table])
    .mockResolvedValueOnce("start").mockResolvedValueOnce("end").mockResolvedValueOnce("start");
  const app = mount();
  await app.findByText("start");
  fireEvent.click(app.getByText("Last"));
  await app.findByText("end");
  expect(invoke).toHaveBeenLastCalledWith("result_page", { id: 4, page: 2 });
  fireEvent.click(app.getByText("First"));
  await app.findByText("start");
  expect(invoke).toHaveBeenLastCalledWith("result_page", { id: 4, page: 0 });
  app.unmount();
});

it("releases once on close and ignores a pending query response", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("start")
    .mockResolvedValueOnce({ pages: 1, matches: 1 });
  const app = mount();
  await app.findByText("start");
  fireEvent.click(app.getByText("Apply"));
  fireEvent.click(app.getByText("Close tables"));
  expect(invoke).toHaveBeenLastCalledWith("close_result", { id: 4 });
  await Promise.resolve();
  app.unmount();
  expect(invoke.mock.calls.map(([method]) => method)).toEqual(["inspect_tables", "result_page", "query_result", "close_result"]);
});

it("closes a snapshot that arrives after the view is gone", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 5 }]);
  mount().unmount();
  await Promise.resolve();
  expect(invoke).toHaveBeenLastCalledWith("close_result", { id: 5 });
});
