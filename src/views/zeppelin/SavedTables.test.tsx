// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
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
  fireEvent.click(app.getByLabelText("Next page"));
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
  expect((app.getByLabelText("Last page") as HTMLButtonElement).disabled).toBe(true);
  expect((app.getByText("Export CSV") as HTMLButtonElement).disabled).toBe(true);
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

it("uses text by default and supports exact numeric sort", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("b\t2");
  const app = mount();
  await app.findByText("10");
  fireEvent.change(app.getByLabelText("Sort column"), { target: { value: "1" } });
  const mode = app.getByLabelText("Sort type") as HTMLSelectElement;
  expect(mode.value).toBe("text");
  fireEvent.change(mode, { target: { value: "numeric" } });
  expect(app.getByText(/invalid values sort last/)).toBeTruthy();
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("2");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    column: 1, options: { mode: "numeric", secondary: null, filterColumn: null },
  }));
  app.unmount();
});

it("sends the date mode and a separate descending numeric sort for ties", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("b\t2");
  const app = mount();
  await app.findByText("10");
  fireEvent.change(app.getByLabelText("Sort column"), { target: { value: "0" } });
  fireEvent.change(app.getByLabelText("Sort type"), { target: { value: "date" } });
  expect(app.getByText(/without an offset use UTC/)).toBeTruthy();
  fireEvent.change(app.getByLabelText("Secondary sort column"), { target: { value: "1" } });
  fireEvent.change(app.getByLabelText("Secondary sort type"), { target: { value: "numeric" } });
  fireEvent.click(app.getByLabelText("Secondary descending"));
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("2");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    column: 0, descending: false, options: {
      mode: "date", secondary: { column: 1, mode: "numeric", descending: true }, filterColumn: null,
    },
  }));
  fireEvent.change(app.getByLabelText("Sort column"), { target: { value: "1" } });
  expect(app.queryByLabelText("Secondary sort type")).toBeNull();
  app.unmount();
});

it("aligns number columns to the right and keeps text columns to the left", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ ...table, headers: ["name", "amount", "note"] }])
    .mockResolvedValueOnce("a\t10\t1\nb\t\tx\nc\t-2.5\t3");
  const app = mount();
  await app.findByText("10");
  const right = (cells: string) => [...app.container.querySelectorAll(cells)].map(cell => cell.classList.contains("num"));
  expect(right("th")).toEqual([false, true, false]);
  expect(right("tbody tr:first-child td")).toEqual([false, true, false]);
  app.unmount();
});

it("exports the applied query by id without loading pages and unlocks on cancel", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce(false);
  const app = mount();
  await app.findByText("10");
  fireEvent.input(app.getByLabelText("Filter all pages"), { target: { value: "not applied" } });
  const button = app.getByText("Export CSV") as HTMLButtonElement;
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("export_saved_csv", { id: table.id, headers: table.headers });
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
    filter: "b", options: { mode: "text", secondary: null, filterColumn: 0 },
  }));
  await waitFor(() => expect(app.getByText<HTMLButtonElement>("Reset").disabled).toBe(false));
  fireEvent.click(app.getByText("Reset"));
  await app.findByText("201 of 201 rows");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({
    filter: "", options: { mode: "text", secondary: null, filterColumn: null },
  }));
  app.unmount();
});

it("moves directly between the first and last pages", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table])
    .mockResolvedValueOnce("start").mockResolvedValueOnce("end").mockResolvedValueOnce("start");
  const app = mount();
  await app.findByText("start");
  fireEvent.click(app.getByLabelText("Last page"));
  await app.findByText("end");
  expect(invoke).toHaveBeenLastCalledWith("result_page", { id: 4, page: 2 });
  fireEvent.click(app.getByLabelText("First page"));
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
  fireEvent.click(app.getByLabelText("Close"));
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

it("reads all rows again when the user clears an applied filter", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 1, matches: 2 }).mockResolvedValueOnce("b\t2")
    .mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("a\t10");
  const app = mount();
  await app.findByText("10");
  const filter = app.getByLabelText("Filter all pages");
  fireEvent.input(filter, { target: { value: "b" } });
  fireEvent.keyDown(filter, { key: "Escape" });
  expect(invoke).not.toHaveBeenCalledWith("query_result", expect.anything());
  fireEvent.input(filter, { target: { value: "b" } });
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("2 of 201 rows");
  fireEvent.keyDown(filter, { key: "Escape" });
  await app.findByText("201 of 201 rows");
  expect(invoke).toHaveBeenCalledWith("query_result", expect.objectContaining({ filter: "" }));
  app.unmount();
});

it("lets the user type a new filter while the cleared filter loads", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10")
    .mockResolvedValueOnce({ pages: 1, matches: 2 }).mockResolvedValueOnce("b\t2")
    .mockReturnValueOnce(new Promise(() => {}));
  const app = mount();
  await app.findByText("10");
  const filter = app.getByLabelText<HTMLInputElement>("Filter all pages");
  fireEvent.input(filter, { target: { value: "b" } });
  fireEvent.click(app.getByText("Apply"));
  await app.findByText("2 of 201 rows");
  fireEvent.input(filter, { target: { value: "" } });
  expect(app.getByText<HTMLButtonElement>("Apply").disabled).toBe(true);
  expect(filter.disabled).toBe(false);
  app.unmount();
});

function deferred() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const filtered = { pages: 2, matches: 101 };
const sentFilters = () => invoke.mock.calls.filter(([method]) => method === "query_result").map(([, args]) => args.filter);
const settle = () => new Promise(resolve => setTimeout(resolve));

async function mountTable() {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([table]).mockResolvedValueOnce("a\t10");
  const app = mount();
  await app.findByText("10");
  const field = app.getByLabelText<HTMLInputElement>("Filter all pages");
  const type = (value: string) => fireEvent.input(field, { target: { value } });
  const apply = app.getByText<HTMLButtonElement>("Apply");
  return { app, type, apply };
}

async function mountFiltered() {
  const view = await mountTable();
  invoke.mockResolvedValueOnce(filtered).mockResolvedValueOnce("b\t2");
  view.type("b");
  fireEvent.click(view.apply);
  await view.app.findByText("101 of 201 rows");
  await waitFor(() => expect(view.apply.disabled).toBe(false));
  return view;
}

it("reads all rows after a query when the user cleared its filter during the request", async () => {
  const { app, type, apply } = await mountTable();
  const answer = deferred();
  const secondAnswer = deferred();
  invoke.mockReturnValueOnce(answer.promise).mockResolvedValueOnce("b\t2").mockReturnValueOnce(secondAnswer.promise)
    .mockResolvedValueOnce("a\t10");
  type("b");
  fireEvent.click(apply);
  type("");
  answer.resolve(filtered);
  await settle();
  expect(sentFilters()).toEqual(["b", ""]);
  expect(apply.disabled).toBe(true);
  secondAnswer.resolve({ pages: 3, matches: 201 });
  await app.findByText("201 of 201 rows");
  await waitFor(() => expect(apply.disabled).toBe(false));
  expect(sentFilters()).toEqual(["b", ""]);
  app.unmount();
});

it.each([["page change", "Next page", "c\t3"], ["CSV export", "Export CSV", undefined]])(
  "reads all rows after a %s when the user cleared the applied filter during it", async (_name, button, result) => {
    const { app, type } = await mountFiltered();
    const answer = deferred();
    invoke.mockReturnValueOnce(answer.promise).mockResolvedValueOnce({ pages: 3, matches: 201 }).mockResolvedValueOnce("a\t10");
    fireEvent.click(app.getByRole("button", { name: button }));
    type("");
    answer.resolve(result);
    await app.findByText("201 of 201 rows");
    expect(sentFilters()).toEqual(["b", ""]);
    app.unmount();
  });

it("does not repeat a failed query for a cleared filter", async () => {
  const { app, type, apply } = await mountFiltered();
  const answer = deferred();
  invoke.mockReturnValueOnce(answer.promise).mockRejectedValue(new Error("no answer"));
  fireEvent.click(app.getByLabelText("Next page"));
  type("");
  answer.resolve("c\t3");
  await waitFor(() => expect(apply.disabled).toBe(false));
  await settle();
  expect(sentFilters()).toEqual(["b", ""]);
  invoke.mockReset().mockResolvedValue(undefined);
  app.unmount();
});

it("starts no query when the user types a new filter before the request ends", async () => {
  const { app, type, apply } = await mountFiltered();
  const answer = deferred();
  invoke.mockReturnValueOnce(answer.promise);
  fireEvent.click(app.getByLabelText("Next page"));
  type("");
  type("c");
  answer.resolve("c\t3");
  await waitFor(() => expect(apply.disabled).toBe(false));
  await settle();
  expect(sentFilters()).toEqual(["b"]);
  app.unmount();
});

it("starts no query for a cleared filter after the panel is closed", async () => {
  const { app, type } = await mountFiltered();
  const answer = deferred();
  invoke.mockReturnValueOnce(answer.promise);
  fireEvent.click(app.getByLabelText("Next page"));
  type("");
  fireEvent.click(app.getByLabelText("Close"));
  answer.resolve("c\t3");
  await settle();
  expect(sentFilters()).toEqual(["b"]);
  app.unmount();
});
