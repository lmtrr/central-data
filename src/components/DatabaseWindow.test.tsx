// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { setSetting, setState } from "../store";
import { queryClient } from "../views/spark/query";
import { parseInterpreter } from "../zeppelin/directive";
import { sparkWorkspace } from "../zeppelin/workspace";
import { shareSnapshot, snapshots } from "../zeppelin/workspaceStore";
import DatabaseWindow from "./DatabaseWindow";

const copyText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

afterEach(() => { cleanup(); localStorage.clear(); setState("connections", []); queryClient.clear(); setFallbackMenu(null); });

it("browses closed notes and shares only the selected snapshot on this connection", () => {
  setState("connections", [{ id: "a", name: "Local", type: "zeppelin", authType: "none" }]);
  createRoot(dispose => {
    sparkWorkspace("note:a:source", () => [{ id: "x", status: "FINISHED", text: "%spark.sql DESCRIBE db.sales",
      results: { msg: [{ type: "TABLE", data: "col_name\tdata_type\namount\tint" }] } }], () => parseInterpreter).save();
    dispose();
  });
  const { getByText, getByRole, getByLabelText, queryByText } = render(() => <DatabaseWindow />);
  const share = () => getByRole("treeitem", { name: "Share for completion" });
  const open = (id: string) => sparkWorkspace(`note:${id}:target`, () => [], () => parseInterpreter);
  const { local, other, dispose } = createRoot(dispose => ({ local: open("a"), other: open("b"), dispose }));
  try {
    fireEvent.click(getByText("Note source"));
    fireEvent.click(getByText("db.sales"));
    expect(getByText("amount")).toBeTruthy();
    fireEvent.input(getByLabelText("Filter tables or columns"), { target: { value: "missing" } });
    expect(queryByText("amount")).toBeNull();
    expect(getByText("No tables or columns match")).toBeTruthy();
    fireEvent.click(getByLabelText("Clear filter"));
    expect(local.shared()).toEqual([]);
    share().focus();
    fireEvent.keyDown(share(), { key: " " });
    expect(share().getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(share());
    expect(local.shared()[0].path).toBe("db.sales");
    expect(other.shared()).toEqual([]);
    expect(local.tables()).toEqual([]);
    fireEvent.click(share());
    expect(local.shared()).toEqual([]);
  } finally { dispose(); }
});

it("keeps the sharing when the user saves the metadata of the note again", () => {
  createRoot(dispose => {
    const source = sparkWorkspace("note:a:source", () => [], () => parseInterpreter);
    source.save();
    shareSnapshot("a", "source", true);
    source.save();
    expect(snapshots("a")[0].shared).toBe(true);
    dispose();
  });
});

it("shows the time of a snapshot in the time zone of the settings", () => {
  setSetting("timeZone", "utc");
  setState("connections", [{ id: "a", name: "Local", type: "zeppelin", authType: "none" }]);
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 2, 3, 4, 5) });
  try {
    createRoot(dispose => {
      sparkWorkspace("note:a:source", () => [], () => parseInterpreter).save();
      dispose();
    });
    const { getByText } = render(() => <DatabaseWindow />);
    expect(getByText("2026-01-02 03:04:05")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    setSetting("timeZone", "local");
  }
});

const zeppelin = (id: string) => ({ id, name: id, type: "zeppelin" as const, authType: "none" as const });
const save = (id: string, tables: object[]) =>
  localStorage.setItem(`zeppelin.workspace.v1:note:${id}:n1`, JSON.stringify({ saved: 1, tables }));
const TABLES = [
  { path: "db.sales", fields: [{ name: "amount", type: "int", partition: false }, { name: "day", type: "date", partition: true }] },
  { path: "db.users", fields: [] },
];

it("moves through the levels of the tree with the arrow keys", () => {
  save("a", TABLES);
  setState("connections", [zeppelin("a")]);
  const { getByText } = render(() => <DatabaseWindow />);
  const row = (name: string) => getByText(name, { selector: ".name" }).closest<HTMLElement>(".tree-item")!;
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  row("Note n1").focus();
  press("ArrowRight");
  expect(row("Note n1").getAttribute("aria-expanded")).toBe("true");
  press("ArrowDown");
  press("ArrowDown");
  expect(document.activeElement).toBe(row("db.sales"));
  press("Enter");
  expect(row("amount").getAttribute("aria-level")).toBe("4");
  expect(row("day").textContent).toContain("date · Partition key");
  press("ArrowLeft");
  expect(row("db.sales").getAttribute("aria-expanded")).toBe("false");
  press("ArrowLeft");
  expect(document.activeElement).toBe(row("Note n1"));
});

it("shows only the tables that match the filter, with their columns", () => {
  save("a", TABLES);
  setState("connections", [zeppelin("a"), zeppelin("b")]);
  const { getByLabelText } = render(() => <DatabaseWindow />);
  fireEvent.input(getByLabelText("Filter tables or columns"), { target: { value: "AMOUNT" } });
  expect([...document.querySelectorAll(".tree-item .name")].map((e) => e.textContent))
    .toEqual(["a", "Note n1", "Share for completion", "db.sales", "amount", "day"]);
});

it("shows one empty state for the panel when no connection has saved metadata", () => {
  setState("connections", [zeppelin("a"), zeppelin("b")]);
  const { getAllByText, queryByRole } = render(() => <DatabaseWindow />);
  expect(getAllByText(/Save metadata/)).toHaveLength(1);
  expect(queryByRole("tree")).toBeNull();
});

it("shows the name of a note that the app loaded before, and its ID without a name", () => {
  save("a", TABLES);
  save("b", TABLES);
  setState("connections", [zeppelin("a"), zeppelin("b")]);
  queryClient.setQueryData(["a", "zeppelin.notes"], [{ id: "n1", name: "Orders", path: "/Sales/Orders" }]);
  const { getByText } = render(() => <DatabaseWindow />);
  expect(getByText("Orders")).toBeTruthy();
  expect(getByText("Note n1")).toBeTruthy();
});

it("shows the name of a note when the note list loads after the panel, without a request of its own", () => {
  save("a", TABLES);
  setState("connections", [zeppelin("a")]);
  const { getByText } = render(() => <DatabaseWindow />);
  getByText("Note n1");
  expect(queryClient.isFetching()).toBe(0);
  queryClient.setQueryData(["a", "zeppelin.notes"], [{ id: "n1", name: "Orders", path: "/Sales/Orders" }]);
  return waitFor(() => getByText("Orders"));
});

it("copies the name of a table and of a column from the menu", () => {
  save("a", TABLES);
  setState("connections", [zeppelin("a")]);
  const { getByText } = render(() => <DatabaseWindow />);
  const copy = (row: string, label: string) => {
    fireEvent.contextMenu(getByText(row));
    fallbackMenu()!.items.find((item) => item.label === label)!.onClick!();
  };
  fireEvent.click(getByText("Note n1"));
  copy("db.sales", "Copy Table Name");
  fireEvent.click(getByText("db.sales"));
  copy("amount", "Copy Column Name");
  expect(copyText.mock.calls).toEqual([["db.sales"], ["amount"]]);
});
