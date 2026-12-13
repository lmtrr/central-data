// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import SavedTables from "./SavedTables";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const mount = () => render(() => <SavedTables conn={{ id: "c", name: "Test", type: "zeppelin", authType: "none" }}
  note={{ id: "n", name: "Sales" }} close={vi.fn()} />);

it("loads a single result page at a time and releases every table on close", async () => {
  const table = { id: 2, headers: ["id"], pages: 2, cell: 1 };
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
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 1, headers: ["id"], pages: 2, cell: 1 }])
    .mockResolvedValueOnce("001").mockResolvedValueOnce(0).mockResolvedValueOnce(2).mockResolvedValueOnce("001");
  const app = mount();
  await app.findByText("001");
  fireEvent.input(app.getByLabelText("Filter all pages"), { target: { value: "none" } });
  fireEvent.click(app.getByText("Apply"));
  await app.findByText(/No matches/);
  expect(app.queryByText("001")).toBeNull();
  fireEvent.click(app.getByText("Reset"));
  await app.findByText("001");
  app.unmount();
});

it("jumps to the last page and ignores out-of-range page numbers", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 8, headers: ["n"], pages: 100000, cell: 2 }])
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

it("closes a snapshot that arrives after the view is gone", async () => {
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([{ id: 5 }]);
  mount().unmount();
  await Promise.resolve();
  expect(invoke).toHaveBeenLastCalledWith("close_result", { id: 5 });
});
