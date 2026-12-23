// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fallbackMenu } from "../contextmenu";
import { formatBytes } from "../format";
import DataTable, { type Col } from "./DataTable";

const copyText = vi.hoisted(() => vi.fn(async () => {}));
const invoke = vi.hoisted(() => vi.fn(async (_method: string, _args?: unknown) => true));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<object>(), invoke }));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

interface Row { id: string }

const ROWS = Array.from({ length: 5000 }, (_, i) => ({ id: `row-${i}` }));
const COLUMNS: Col<Row>[] = [{ id: "id", header: "ID", accessor: (r) => r.id }];

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const shown = () => [...document.querySelectorAll("tr[data-row]")].map((r) => r.getAttribute("data-row"));

it("keeps only the rows near the visible part of a long table in the page", async () => {
  // jsdom has no layout, so the virtualizer reads its size from clientHeight.
  render(() => <DataTable tableKey="long" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id} />);
  await waitFor(() => expect(shown()[0]).toBe("row-0"));
  expect(shown().length).toBeLessThan(60);
  const wrap = document.querySelector(".table-wrap")!;
  wrap.scrollTop = 30 * 3000;
  fireEvent.scroll(wrap);
  expect(shown()).toContain("row-3000");
  expect(shown()).not.toContain("row-0");
});

it("shows every row of a table that a filter makes short", () => {
  const [filter, setFilter] = createSignal("");
  render(() => <DataTable tableKey="filtered" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id} filter={filter()} />);
  setFilter("row-499");
  expect(shown()).toHaveLength(11);
});

it("selects rows with the arrow keys past the rows in the page", () => {
  const [selected, setSelected] = createSignal<string | null>("row-2999");
  render(() => (
    <DataTable tableKey="keys" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id}
      selectedKey={selected()} onSelect={(r) => setSelected(r.id)} />
  ));
  fireEvent.keyDown(document.querySelector("table")!, { key: "ArrowDown" });
  expect(selected()).toBe("row-3000");
});

it("scrolls to a row that a link selects, and not again after a refresh", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(30 * ROWS.length);
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: ScrollToOptions | number) {
    this.scrollTop = (to as ScrollToOptions).top ?? 0;
    fireEvent.scroll(this);
  } as typeof HTMLElement.prototype.scrollTo;
  const [rows, setRows] = createSignal<Row[]>([]);
  render(() => <DataTable tableKey="link" data={rows()} columns={COLUMNS} rowKey={(r) => r.id} selectedKey="row-3000" onSelect={() => {}} />);
  setRows(ROWS);
  await waitFor(() => expect(shown()).toContain("row-3000"));
  const wrap = document.querySelector(".table-wrap")!;
  wrap.scrollTop = 0;
  fireEvent.scroll(wrap);
  setRows([...ROWS]);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(shown()).toContain("row-0");
});

it("opens a row with Enter or a double-click", () => {
  const onOpen = vi.fn();
  render(() => <DataTable tableKey="open" data={ROWS.slice(0, 3)} columns={COLUMNS} rowKey={(r) => r.id} selectedKey="row-1" onOpen={onOpen} />);
  fireEvent.keyDown(document.querySelector("table")!, { key: "Enter" });
  fireEvent.dblClick(document.querySelector("tr[data-row=row-2] td")!);
  expect(onOpen.mock.calls.map(([row]) => row.id)).toEqual(["row-1", "row-2"]);
});

it("opens the address of a link cell only with a click on its text", () => {
  const onSelect = vi.fn();
  const columns: Col<Row>[] = [
    { id: "link", header: "Link", kind: "link", accessor: (r) => `Open ${r.id}`, href: (r) => (r.id === "row-1" ? null : `http://${r.id}`) },
  ];
  render(() => <DataTable tableKey="href" data={ROWS.slice(0, 2)} columns={columns} rowKey={(r) => r.id} onSelect={onSelect} />);
  const [link, noAddress] = document.querySelectorAll("td .link");
  fireEvent.keyDown(document.querySelector("table")!, { key: "ArrowDown" });
  fireEvent.contextMenu(link);
  fireEvent.click(link.closest("td")!);
  fireEvent.click(noAddress);
  expect(openUrl).not.toHaveBeenCalled();
  onSelect.mockClear();
  fireEvent.click(link);
  expect(openUrl.mock.calls).toEqual([["http://row-0"]]);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it("keeps a cell with a tab, a line break or a quote as one cell in the copied text", () => {
  const rows = [{ id: 'a\t"b"\nc' }, { id: "plain" }];
  render(() => <DataTable tableKey="copy" data={rows} columns={COLUMNS} rowKey={(r) => r.id} />);
  fireEvent.contextMenu(document.querySelector("tr[data-row]")!);
  fallbackMenu()!.items.find((item) => item.label === "Copy All Rows")!.onClick!();
  expect(copyText).toHaveBeenCalledWith('ID\n"a\t""b""\nc"\nplain');
});

it("sorts with Enter and Space on a column header", () => {
  render(() => <DataTable tableKey="keyboard" data={ROWS.slice(0, 3)} columns={COLUMNS} rowKey={(r) => r.id} />);
  const header = document.querySelector("th")!;
  fireEvent.keyDown(header, { key: "Enter" });
  expect(header.getAttribute("aria-sort")).toBe("ascending");
  fireEvent.keyDown(header, { key: " " });
  expect(shown()).toEqual(["row-2", "row-1", "row-0"]);
});

it("keeps the width of a column for the next time, and a double-click resets it", () => {
  const columns: Col<Row>[] = [{ id: "id", header: "ID", accessor: (r) => r.id, width: 100 }, { id: "last", header: "Last", accessor: () => "" }];
  const show = () => render(() => <DataTable tableKey="widths" data={ROWS.slice(0, 3)} columns={columns} rowKey={(r) => r.id} />);
  const header = () => document.querySelector("th")!;
  const edge = () => header().querySelector(".col-resize")!;
  const first = show();
  fireEvent.mouseDown(edge(), { clientX: 100 });
  fireEvent.mouseMove(document, { clientX: 150 });
  fireEvent.mouseUp(document, { clientX: 150 });
  expect(header().style.width).toBe("150px");
  first.unmount();

  const second = show();
  expect(header().style.width).toBe("150px");
  fireEvent.dblClick(edge());
  expect(header().style.width).toBe("100px");
  second.unmount();

  show();
  expect(header().style.width).toBe("100px");
});

it("exports the filtered rows and the visible columns as CSV with the text of the table", async () => {
  const columns: Col<Row>[] = [
    { id: "id", header: "ID", accessor: (r) => r.id },
    { id: "size", header: "Size", accessor: (r) => r.id === "row-1" ? 2048 : null, kind: "bytes" },
    { id: "hidden", header: "Hidden", accessor: () => "secret", defaultHidden: true },
  ];
  render(() => <DataTable tableKey="csv" data={ROWS.slice(0, 13)} columns={columns} rowKey={(r) => r.id} filter="row-1" />);
  fireEvent.contextMenu(document.querySelector("tr[data-row]")!);
  fallbackMenu()!.items.find((item) => item.label === "Export All Rows as CSV…")!.onClick!();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("export_result_csv", {
    csv: `ID,Size\r\nrow-1,${formatBytes(2048)}\r\nrow-10,\r\nrow-11,\r\nrow-12,`,
  }));
});

interface SelectionTable { rows?: Row[]; onOpen?: (row: Row) => void }

function showSelection({ rows = ROWS.slice(0, 6), onOpen }: SelectionTable = {}) {
  const [data, setData] = createSignal(rows);
  const [filter, setFilter] = createSignal("");
  const [keys, setKeys] = createSignal<ReadonlySet<string>>(new Set());
  render(() => (
    <DataTable tableKey="several" data={data()} columns={COLUMNS} rowKey={(r) => r.id} filter={filter()} onOpen={onOpen}
      selectedKeys={keys()} onSelectKeys={setKeys}
      rowMenu={(r) => [{ label: `One ${r.id}` }]} rowsMenu={(several) => [{ label: several.map((r) => r.id).join() }]} />
  ));
  const table = document.querySelector("table")!;
  return {
    table, setData, setFilter, setKeys,
    selected: () => [...keys()].map((key) => Number(key.slice("row-".length))),
    cell: (n: number) => document.querySelector(`tr[data-row=row-${n}] td`)!,
    click: (n: number, keysDown: MouseEventInit = {}) => fireEvent.click(document.querySelector(`tr[data-row=row-${n}] td`)!, keysDown),
    press: (key: string, keysDown: KeyboardEventInit = {}) => fireEvent.keyDown(table, { key, ...keysDown }),
  };
}

it("adds and removes a row with Cmd+click, and a click selects one row", () => {
  const { click, selected, table } = showSelection();
  click(1);
  click(3, { metaKey: true });
  expect(selected()).toEqual([1, 3]);
  const marked = [...document.querySelectorAll("tr[aria-selected=true]")].map((r) => r.getAttribute("data-row"));
  expect(marked).toEqual(["row-1", "row-3"]);
  expect(table.getAttribute("aria-multiselectable")).toBe("true");
  expect(table.getAttribute("role")).toBe("grid");
  click(1, { metaKey: true });
  expect(selected()).toEqual([3]);
  click(4);
  expect(selected()).toEqual([4]);
});

it("selects the range from the last clicked row in the displayed order", () => {
  const { click, selected } = showSelection();
  click(1);
  click(3, { shiftKey: true });
  expect(selected()).toEqual([1, 2, 3]);
  click(0, { shiftKey: true });
  expect(selected()).toEqual([0, 1]);
  const header = document.querySelector("th")!;
  fireEvent.click(header);
  fireEvent.click(header);
  expect(shown()[0]).toBe("row-5");
  click(4);
  click(2, { shiftKey: true });
  expect(selected()).toEqual([4, 3, 2]);
});

it("does not select the text of the page with Shift+click, and the table gets the focus", () => {
  const { cell, table } = showSelection();
  expect(fireEvent.mouseDown(cell(1), { shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(table);
  expect(fireEvent.mouseDown(cell(1))).toBe(true);
});

it("extends the range with Shift+Arrow, and an arrow key selects one row again", () => {
  const { click, press, selected } = showSelection();
  click(2);
  press("ArrowDown", { shiftKey: true });
  press("ArrowDown", { shiftKey: true });
  expect(selected()).toEqual([2, 3, 4]);
  for (let i = 0; i < 3; i++) press("ArrowUp", { shiftKey: true });
  expect(selected()).toEqual([1, 2]);
  press("ArrowDown");
  expect(selected()).toEqual([2]);
});

it("selects all displayed rows with Cmd+A only when the table has the focus, and Escape goes back", () => {
  const { click, press, selected, setFilter } = showSelection({ rows: ROWS.slice(0, 12) });
  setFilter("row-1");
  click(10);
  fireEvent.keyDown(document.querySelector("th")!, { key: "a", metaKey: true });
  expect(selected()).toEqual([10]);
  expect(press("a", { metaKey: true })).toBe(false);
  expect(selected()).toEqual([1, 10, 11]);
  press("Escape");
  expect(selected()).toEqual([10]);
  press("Escape");
  expect(selected()).toEqual([]);
});

it("opens a row with Enter only when it is the only selected row", () => {
  const onOpen = vi.fn();
  const { click, press } = showSelection({ onOpen });
  click(1);
  click(2, { metaKey: true });
  press("Enter");
  expect(onOpen).not.toHaveBeenCalled();
  click(2);
  press("Enter");
  expect(onOpen.mock.calls).toEqual([[ROWS[2]]]);
});

it("keeps a selection of more than one row on a right-click in it, and selects a different row", () => {
  const { click, cell, selected } = showSelection();
  const labels = () => fallbackMenu()!.items.map((item) => item.label);
  click(3);
  click(1, { metaKey: true });
  fireEvent.contextMenu(cell(3));
  expect(selected()).toEqual([3, 1]);
  expect(labels()).toEqual(["row-1,row-3"]);
  fireEvent.contextMenu(cell(2));
  expect(selected()).toEqual([2]);
  expect(labels()).toContain("One row-2");
  expect(labels()).toContain("Copy Row");
});

it("removes the rows that are not displayed from the selection", () => {
  const { press, selected, setFilter, setData } = showSelection({ rows: ROWS.slice(0, 12) });
  press("a", { metaKey: true });
  setFilter("row-1");
  expect(selected()).toEqual([1, 10, 11]);
  setFilter("");
  expect(selected()).toEqual([1, 10, 11]);
  setData(ROWS.slice(0, 11));
  expect(selected()).toEqual([1, 10]);
  setData([]);
  expect(selected()).toEqual([]);
});

it("starts a new range when the last clicked row is not displayed", () => {
  const { click, selected, setFilter } = showSelection({ rows: ROWS.slice(0, 12) });
  click(5);
  setFilter("row-1");
  click(11, { shiftKey: true });
  expect(selected()).toEqual([11]);
});

it("selects a range over rows of a long table that are not in the page", async () => {
  const { click, press, selected } = showSelection({ rows: ROWS });
  await waitFor(() => expect(shown()[0]).toBe("row-0"));
  click(2);
  const wrap = document.querySelector(".table-wrap")!;
  wrap.scrollTop = 30 * 3000;
  fireEvent.scroll(wrap);
  expect(shown()).not.toContain("row-2");
  click(3000, { shiftKey: true });
  expect(selected()).toHaveLength(2999);
  press("ArrowDown", { shiftKey: true });
  expect(selected().at(-1)).toBe(3001);
  press("a", { metaKey: true });
  expect(selected()).toHaveLength(5000);
});

it.each([undefined, 10])("sorts by the sort value of a column and shows its text with the page size %s", (pageSize) => {
  const columns: Col<number>[] = [{ id: "size", header: "Size", accessor: (n) => `${formatBytes(n)} used`, sortValue: (n) => n }];
  render(() => <DataTable tableKey="sort-value" data={[2048, 900, 1024]} columns={columns} rowKey={String} pageSize={pageSize} />);
  fireEvent.click(document.querySelector("th")!);
  expect([...document.querySelectorAll("tr[data-row] td")].map((td) => td.textContent)).toEqual(["900 B used", "1.0 KiB used", "2.0 KiB used"]);
});

it("keeps the shown number of frozen columns when the columns change", () => {
  const columns = (): Col<Row>[] => ["a", "b", "c"].map((id) => ({ id, header: id, accessor: (r) => r.id }));
  const [current, setCurrent] = createSignal(columns());
  render(() => <DataTable tableKey="freeze" data={ROWS.slice(0, 5)} columns={current()} rowKey={(r) => r.id} pageSize={10} onExport={() => {}} />);
  const list = document.querySelector<HTMLSelectElement>('[aria-label="Freeze columns"]')!;
  fireEvent.change(list, { target: { value: "2" } });
  setCurrent(columns());
  expect(list.value).toBe("2");
});
