// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import Folder from "lucide-solid/icons/folder";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fallbackMenu } from "../contextmenu";
import { formatBytes } from "../format";
import { clearMessages, messages } from "../status";
import { setSetting, setting } from "../store";
import DataTable, { usageColumn, type Col } from "./DataTable";

const copyText = vi.hoisted(() => vi.fn(async () => {}));
const invoke = vi.hoisted(() => vi.fn(async (_method: string, _args?: unknown) => true));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<object>(), invoke }));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) } }));
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

interface Row { id: string }

const ROWS = Array.from({ length: 5000 }, (_, i) => ({ id: `row-${i}` }));
const COLUMNS: Col<Row>[] = [{ id: "id", header: "ID", accessor: (r) => r.id }];

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); copyText.mockClear(); clearMessages(); });

const shown = () => [...document.querySelectorAll("tr[data-row]")].map((r) => r.getAttribute("data-row"));

it("keeps only the rows near the visible part of a long table in the page", async () => {
  // jsdom has no layout, so the virtualizer reads its size from clientHeight.
  render(() => <DataTable tableKey="long" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id} />);
  await waitFor(() => expect(shown()[0]).toBe("row-0"));
  expect(shown().length).toBeLessThan(60);
  const wrap = document.querySelector(".table-wrap")!;
  wrap.scrollTop = 26 * 3000;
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

it("reads a conditional selected key in an event without a computation that stays", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const onOpen = vi.fn();
  const [selected] = createSignal<Row | null>(ROWS[1]);
  render(() => (
    <DataTable tableKey="conditional" data={ROWS.slice(0, 3)} columns={COLUMNS} rowKey={(r) => r.id}
      selectedKey={selected() ? String(selected()!.id) : null} onSelect={() => {}} onOpen={onOpen} />
  ));
  fireEvent.keyDown(document.querySelector("table")!, { key: "Enter" });
  expect(onOpen).toHaveBeenCalledWith(ROWS[1]);
  expect(warn).not.toHaveBeenCalled();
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
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(26 * ROWS.length);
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

it("opens the address of a link cell with the Enter key on the link", () => {
  const onOpen = vi.fn();
  const columns: Col<Row>[] = [
    { id: "link", header: "Link", kind: "link", accessor: (r) => `Open ${r.id}`, href: (r) => (r.id === "row-1" ? null : `http://${r.id}`) },
  ];
  render(() => <DataTable tableKey="href" data={ROWS.slice(0, 2)} columns={columns} rowKey={(r) => r.id} onOpen={onOpen} />);
  const link = screen.getByRole("link");
  expect([link.textContent, link.tabIndex]).toEqual(["Open row-0", 0]);
  fireEvent.keyDown(link, { key: "Enter" });
  expect(openUrl.mock.calls).toEqual([["http://row-0"]]);
  expect(onOpen).not.toHaveBeenCalled();
});

it("shows a dash for a progress that is not a number", () => {
  const columns: Col<Row>[] = [{ id: "progress", header: "Progress", kind: "progress", accessor: (r) => (r.id === "row-0" ? NaN : 40) }];
  render(() => <DataTable tableKey="progress" data={ROWS.slice(0, 2)} columns={columns} rowKey={(r) => r.id} />);
  expect([...document.querySelectorAll("tbody .row td")].map((cell) => cell.textContent)).toEqual(["—", "40 %"]);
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

const SIZED_COLUMNS: Col<Row>[] = [
  { id: "id", header: "ID", accessor: (r) => r.id, width: 360, flexible: true },
  { id: "size", header: "Size", accessor: () => "", width: 100 },
  { id: "last", header: "Last", accessor: () => "", width: 170 },
];
const CHOOSER = 28;

function dragColumn(index: number, from: number, to: number) {
  fireEvent.mouseDown(document.querySelectorAll("th .col-resize")[index], { clientX: from });
  fireEvent.mouseMove(document, { clientX: to });
  fireEvent.mouseUp(document, { clientX: to });
}

/** Gives a width to the area of the table, because jsdom has no layout. */
function stubTableArea() {
  const callbacks: ((entries: unknown[]) => void)[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: unknown[]) => void) { callbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  return (width: number) => callbacks.forEach((callback) => callback([{ contentRect: { width } }]));
}

it("keeps the full width of the last column in the minimum width after a drag", () => {
  render(() => <DataTable tableKey="min-width" data={ROWS.slice(0, 3)} columns={SIZED_COLUMNS} rowKey={(r) => r.id} />);
  const minWidth = () => document.querySelector("table")!.style.minWidth;
  expect(minWidth()).toBe(`${360 + 100 + 170 + CHOOSER}px`);
  dragColumn(0, 100, 598);
  expect(minWidth()).toBe(`${858 + 100 + 170 + CHOOSER}px`);
});

it("gives the free space to the flexible column until the user sets its width", () => {
  const resize = stubTableArea();
  const others = 100 + 170 + CHOOSER;
  const width = () => document.querySelector("th")!.style.width;
  render(() => <DataTable tableKey="flexible" data={ROWS.slice(0, 3)} columns={SIZED_COLUMNS} rowKey={(r) => r.id} />);
  const widthIn = (area: number) => { resize(area); return width(); };
  expect(width()).toBe("360px");
  expect([others + 450, others + 250, 300, 2000].map(widthIn)).toEqual(["450px", "250px", "160px", "560px"]);
  expect(widthIn(others + 300)).toBe("300px");
  // A hidden tab has no width.
  expect(widthIn(0)).toBe("300px");

  dragColumn(0, 100, 100);
  expect(widthIn(others + 310)).toBe("310px");
  dragColumn(0, 100, 150);
  expect(width()).toBe("360px");
  expect(setting("widths:flexible", {})).toEqual({ id: 360 });
  expect(widthIn(2000)).toBe("360px");
  resize(others + 300);
  fireEvent.dblClick(document.querySelector("th .col-resize")!);
  expect(width()).toBe("300px");
  expect(setting("widths:flexible", {})).toEqual({});
});

it("keeps the width of the flexible column during a drag of a different column, so the edge follows the mouse", () => {
  const resize = stubTableArea();
  render(() => <DataTable tableKey="other-drag" data={ROWS.slice(0, 3)} columns={SIZED_COLUMNS} rowKey={(r) => r.id} />);
  resize(100 + 170 + CHOOSER + 400);
  dragColumn(1, 100, 150);
  expect([...document.querySelectorAll("th")].slice(0, 2).map((th) => th.style.width)).toEqual(["400px", "150px"]);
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

it("extends the range from a row that the view selected without a click", () => {
  const { press, selected, setKeys } = showSelection();
  setKeys(new Set(["row-2"]));
  press("ArrowDown", { shiftKey: true });
  expect(selected()).toEqual([2, 3]);
  press("ArrowDown", { shiftKey: true });
  expect(selected()).toEqual([2, 3, 4]);
  setKeys(new Set(["row-0"]));
  press("ArrowDown", { shiftKey: true });
  expect(selected()).toEqual([0, 1]);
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

it("copies the selected rows with Command+C in the displayed order, and leaves selected text to the webview", () => {
  const { click, press } = showSelection();
  click(3);
  click(1, { metaKey: true });
  expect(press("c", { metaKey: true })).toBe(false);
  expect(copyText).toHaveBeenLastCalledWith("row-1\nrow-3");
  vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as Selection);
  expect(press("c", { metaKey: true })).toBe(true);
  expect(copyText).toHaveBeenCalledOnce();
});

it("copies the selected row of a table with one selected row, and reports a refused clipboard", async () => {
  render(() => <DataTable tableKey="copy-one" data={ROWS.slice(0, 3)} columns={COLUMNS} rowKey={(r) => r.id}
    selectedKey="row-2" onSelect={() => {}} />);
  copyText.mockRejectedValueOnce(new Error("Clipboard refused"));
  fireEvent.keyDown(document.querySelector("table")!, { key: "c", metaKey: true });
  expect(copyText).toHaveBeenLastCalledWith("row-2");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Clipboard refused"]));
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
  wrap.scrollTop = 26 * 3000;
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

it("shows placeholder rows only during the first load", () => {
  const [rows, setRows] = createSignal<Row[]>([]);
  const [loading, setLoading] = createSignal(true);
  render(() => <DataTable tableKey="first-load" data={rows()} columns={COLUMNS} rowKey={(r) => r.id} loading={loading()} />);
  const wrap = document.querySelector(".table-wrap")!;
  expect(document.querySelectorAll("tr.skeleton")).toHaveLength(6);
  expect(wrap.getAttribute("aria-busy")).toBe("true");
  expect(screen.getByText("Loading…")).toBeTruthy();
  setRows(ROWS.slice(0, 2));
  expect(document.querySelectorAll("tr.skeleton")).toHaveLength(0);
  setLoading(false);
  expect(wrap.hasAttribute("aria-busy")).toBe(false);
  expect(screen.queryByText("Loading…")).toBeNull();
});

it("finds a name that macOS saved with separate accents", () => {
  const rows = ["Hu\u00ea\u0301.csv".normalize("NFD"), "other.csv"].map((id) => ({ ...ROWS[0], id }));
  const { container } = render(() => (
    <DataTable tableKey="accents" data={rows} columns={[{ id: "id", header: "Name", accessor: (r) => r.id }]} rowKey={(r) => r.id}
      filter={"hu\u1ebf"} />
  ));
  expect([...container.querySelectorAll("tr[data-row]")].map((row) => row.getAttribute("data-row"))).toEqual([rows[0].id]);
});

it("tells if the table is empty or if the filter hides all rows", () => {
  const [rows, setRows] = createSignal(ROWS.slice(0, 2));
  render(() => <DataTable tableKey="empty" data={rows()} columns={COLUMNS} rowKey={(r) => r.id} filter="other" emptyText="No jobs" />);
  const text = () => document.querySelector(".empty-state")!.textContent;
  expect(text()).toBe("No rows match the filter");
  setRows([]);
  expect(text()).toBe("No jobs");
});

it("shows a sign at the right edge until the last column is visible", () => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1000);
  render(() => <DataTable tableKey="edge" data={ROWS.slice(0, 2)} columns={COLUMNS} rowKey={(r) => r.id} />);
  const wrap = document.querySelector(".table-wrap")!;
  const sign = () => document.querySelector(".right-edge");
  expect(sign()).not.toBeNull();
  wrap.scrollLeft = 200;
  fireEvent.scroll(wrap);
  expect(sign()).toBeNull();
  wrap.scrollLeft = 100;
  fireEvent.scroll(wrap);
  expect(sign()).not.toBeNull();
});

it("shows the icon of a column and copies only the text", () => {
  const columns: Col<Row>[] = [{ ...COLUMNS[0], icon: () => Folder }];
  render(() => <DataTable tableKey="icon" data={ROWS.slice(0, 1)} columns={columns} rowKey={(r) => r.id} />);
  const cell = document.querySelector("tr[data-row] td")!;
  expect(cell.querySelector("svg.lucide-folder")).not.toBeNull();
  fireEvent.contextMenu(cell);
  fallbackMenu()!.items.find((item) => item.label === "Copy Row")!.onClick!();
  expect(copyText).toHaveBeenLastCalledWith("row-0");
});

it("shows a short duration, and gives the exact one in the tooltip, the copy and the export", async () => {
  const duration = (24 * 60 + 55) * 60_000;
  const columns: Col<Row>[] = [{ id: "time", header: "Time", accessor: () => duration, kind: "duration" }];
  render(() => <DataTable tableKey="duration" data={ROWS.slice(0, 1)} columns={columns} rowKey={(r) => r.id} />);
  const cell = document.querySelector("tr[data-row] td")!;
  expect(cell.textContent).toBe("1 d");
  expect(cell.getAttribute("title")).toBe("1 d 0 h 55 min");
  fireEvent.contextMenu(cell);
  const run = (label: string) => fallbackMenu()!.items.find((item) => item.label === label)!.onClick!();
  run("Copy Row");
  expect(copyText).toHaveBeenLastCalledWith("1 d 0 h 55 min");
  run("Export All Rows as CSV…");
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("export_result_csv", { csv: "Time\r\n1 d 0 h 55 min" }));
});

interface Load { id: string; used: number | null; total: number | null }
const LOAD_COLUMNS = [usageColumn<Load>("load", "Load", 200, (r) => r, formatBytes)];
const GIB = 1024 ** 3;

it("shows a usage as a text with a meter, and copies only the text", () => {
  const rows = [{ id: "a", used: 12 * GIB, total: 64 * GIB }, { id: "b", used: null, total: null }];
  render(() => <DataTable tableKey="usage" data={rows} columns={LOAD_COLUMNS} rowKey={(r) => r.id} />);
  const [known, unknown] = document.querySelectorAll("tr[data-row] td");
  expect(known.textContent).toBe("12.0 / 64.0 GiB");
  expect(known.querySelector<HTMLElement>(".meter .fill")!.style.width).toBe("18.75%");
  expect(unknown.textContent).toBe("—");
  expect(unknown.querySelector(".meter")).toBeNull();
  fireEvent.contextMenu(known);
  fallbackMenu()!.items.find((item) => item.label === "Copy Row")!.onClick!();
  expect(copyText).toHaveBeenLastCalledWith("12.0 / 64.0 GiB");
});

it("sorts a usage by the used part, with the largest value first", () => {
  const rows = [{ id: "small", used: 900, total: 4 * GIB }, { id: "large", used: 2 * GIB, total: 4 * GIB }];
  render(() => <DataTable tableKey="usage-sort" data={rows} columns={LOAD_COLUMNS} rowKey={(r) => r.id} />);
  fireEvent.click(screen.getByText("Load"));
  expect(shown()).toEqual(["large", "small"]);
  fireEvent.click(screen.getByText("Load"));
  expect(shown()).toEqual(["small", "large"]);
});

it("shows a progress without a total as a percentage, and other progress as a count", () => {
  const columns: Col<Row>[] = [
    { id: "percent", header: "Percent", kind: "progress", accessor: () => 40 },
    { id: "count", header: "Count", kind: "progress", accessor: () => 40, progressTotal: () => 100 },
  ];
  render(() => <DataTable tableKey="progress" data={ROWS.slice(0, 1)} columns={columns} rowKey={(r) => r.id} />);
  expect([...document.querySelectorAll("tr[data-row] td")].map((td) => td.textContent)).toEqual(["40 %", "40/100"]);
});

it("keeps the saved column settings when a column is gone", () => {
  setSetting("columns:old", { id: false, gone: false });
  setSetting("widths:old", { load: 260, gone: 90 });
  const columns: Col<Load>[] = [{ id: "id", header: "ID", accessor: (r) => r.id }, ...LOAD_COLUMNS];
  render(() => <DataTable tableKey="old" data={[{ id: "a", used: 1, total: 2 }]} columns={columns} rowKey={(r) => r.id} />);
  expect([...document.querySelectorAll("tr[data-row] td")].map((td) => td.textContent)).toEqual(["1 / 2 B"]);
});

it("hides a new column that is hidden by default when the user saved the columns before", () => {
  setSetting("columns:new", { id: true });
  const columns: Col<Row>[] = [...COLUMNS, { id: "extra", header: "Extra", accessor: () => "extra", defaultHidden: true }];
  render(() => <DataTable tableKey="new" data={ROWS.slice(0, 1)} columns={columns} rowKey={(r) => r.id} />);
  expect([...document.querySelectorAll("tr[data-row] td")].map((td) => td.textContent)).toEqual(["row-0"]);
});

it("aligns numbers, sizes and durations at the right, in the head and in the cells", () => {
  const kinds = ["text", "number", "bytes", "duration", "date"] as const;
  const { container } = render(() => (
    <DataTable tableKey="align" data={[1]} rowKey={String}
      columns={kinds.map((kind) => ({ id: kind, header: kind, kind, accessor: (n: number) => n }))} />
  ));
  const right = (selector: string) => [...container.querySelectorAll(selector)].map((cell) => cell.classList.contains("num"));
  expect(right("tbody td")).toEqual([false, true, true, true, false]);
  expect(right("thead th:not(.th-chooser)")).toEqual([false, true, true, true, false]);
});

it("groups the digits of a count, but gives the plain number to a copy", () => {
  render(() => (
    <DataTable tableKey="count" data={[{ sent: 1234567 }]} rowKey={() => "a"} rowMenu={() => []}
      columns={[{ id: "sent", header: "Sent", kind: "count", accessor: (row) => row.sent }]} />
  ));
  const cell = screen.getByTitle("1234567");
  expect(cell.textContent).toBe((1234567).toLocaleString());
  expect(cell.textContent).not.toBe("1234567");
  fireEvent.contextMenu(cell);
  fallbackMenu()!.items.find((item) => item.label === "Copy Row")!.onClick!();
  expect(copyText).toHaveBeenLastCalledWith("1234567");
});

it("filters a date by the shown text and not by its number", () => {
  const time = new Date(2026, 11, 22, 17, 40).getTime();
  const columns: Col<{ id: string; time: number }>[] = [
    { id: "id", header: "ID", accessor: (r) => r.id },
    { id: "time", header: "Time", kind: "date", accessor: (r) => r.time },
  ];
  const [filter, setFilter] = createSignal("2026-12-22 17:40");
  render(() => <DataTable tableKey="dates" data={[{ id: "a", time }]} columns={columns} rowKey={(r) => r.id} filter={filter()} />);
  expect(shown()).toEqual(["a"]);
  setFilter(String(time).slice(0, 4));
  expect(shown()).toEqual([]);
});

it("filters a status and a count by the shown text and by the plain value", () => {
  type Task = { id: string; state: string; sent: number };
  const columns: Col<Task>[] = [
    { id: "state", header: "State", kind: "status", accessor: (r) => r.state },
    { id: "sent", header: "Sent", kind: "count", accessor: (r) => r.sent },
  ];
  const data = [{ id: "a", state: "IN_PROGRESS", sent: 1234567 }, { id: "b", state: "DONE", sent: 5 }];
  const [filter, setFilter] = createSignal("");
  render(() => <DataTable tableKey="shown-text" data={data} columns={columns} rowKey={(r) => r.id} filter={filter()} />);
  for (const text of ["in progress", "IN_PROGRESS", (1234567).toLocaleString(), "1234567"]) {
    setFilter(text);
    expect(shown()).toEqual(["a"]);
  }
});

it("goes one page or to an end with Page Up, Page Down, Home and End", () => {
  const [selected, setSelected] = createSignal<string | null>("row-100");
  render(() => (
    <DataTable tableKey="pages" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id}
      selectedKey={selected()} onSelect={(r) => setSelected(r.id)} />
  ));
  const after = (key: string) => {
    fireEvent.keyDown(document.querySelector("table")!, { key });
    return selected();
  };
  // 320 px have the header and 11 full rows.
  expect(["PageDown", "PageUp", "End", "PageDown", "Home", "PageUp"].map(after))
    .toEqual(["row-111", "row-100", "row-4999", "row-4999", "row-0", "row-0"]);
});

it("lets the browser scroll a table without a selection with the arrow keys", () => {
  render(() => <DataTable tableKey="plain" data={ROWS} columns={COLUMNS} rowKey={(r) => r.id} />);
  // The result is false when the table prevents the default action.
  expect(fireEvent.keyDown(document.querySelector("table")!, { key: "ArrowDown" })).toBe(true);
});

it.each([
  ["no selection", {}, undefined],
  ["one selected row", { onSelect: () => {} }, "CmdOrCtrl+C"],
  ["several selected rows", { onSelectKeys: () => {} }, "CmdOrCtrl+C"],
])("shows the key of Copy Row only where it copies rows: %s", (_table, selection, key) => {
  render(() => <DataTable tableKey="copy-key" data={ROWS.slice(0, 1)} columns={COLUMNS} rowKey={(r) => r.id} {...selection} />);
  fireEvent.contextMenu(document.querySelector("tr[data-row] td")!);
  expect(fallbackMenu()!.items.find((item) => item.label === "Copy Row")!.accelerator).toBe(key);
});

it("shows the commands of a row before the copy commands, and the delete commands last", () => {
  const separator = { label: "", separator: true };
  const rowMenu = () => [{ label: "Open" }, separator, { label: "Rename…" }, { label: "Delete…", danger: true }, separator, { label: "Inspect" }];
  render(() => <DataTable tableKey="menu-order" data={ROWS.slice(0, 1)} columns={COLUMNS} rowKey={(r) => r.id} rowMenu={rowMenu} />);
  fireEvent.contextMenu(document.querySelector("tr[data-row] td")!);
  expect(fallbackMenu()!.items.map((item) => (item.separator ? "-" : item.label))).toEqual([
    "Open", "-", "Rename…", "-", "Inspect", "-",
    'Copy "ID"', "Copy Row", "Copy All Rows", "Export All Rows as CSV…", "-", "Delete…",
  ]);
});
