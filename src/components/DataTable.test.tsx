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
