// @vitest-environment jsdom
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import ResultView from "./ResultView";
import { messages } from "../../status";
import { selectionExport } from "../../zeppelin/selectionExport";

const invoke = vi.hoisted(() => vi.fn());
const copy = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../contextmenu", () => ({ copyText: copy }));
const chart = vi.hoisted(() => ({
  dispose: vi.fn(), setOption: vi.fn(), resize: vi.fn(), getDataURL: vi.fn(),
  on: vi.fn((_event: string, listener: () => void) => listener()),
}));
vi.mock("./charts", () => ({ init: () => chart }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(cleanup);

// The view keeps the chart of each cell, so each test needs its own cell.
let cells = 0;

function mount(data: string) {
  const id = `p${cells++}`;
  return render(() => <ResultView results={{ msg: [{ type: "TABLE", data }] }} noteKey="n" paragraphId={id} />);
}

it("reveals long logs in steps without splitting a surrogate pair", () => {
  const first = "a".repeat(65535);
  const data = first + "\uD83D\uDE00" + first + "last";
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data }] }} noteKey="n" paragraphId="p" />);
  const text = () => app.container.querySelector("pre")?.textContent;
  expect(text()).toBe(first);
  fireEvent.click(app.getByText("Show more output"));
  expect(text()).not.toContain("last");
  fireEvent.click(app.getByText("Show all output"));
  expect(text()).toBe(data);
});

it("keeps all output of a running cell visible when more output arrives", () => {
  const log = "line of the log\n".repeat(6000);
  const [data, setData] = createSignal(log);
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data: data() }] }} noteKey="n" paragraphId="p" />);
  fireEvent.click(app.getByText("Show all output"));
  setData(`${log}the end`);
  expect(app.container.querySelector("pre")?.textContent).toBe(`${log}the end`);
});

it("shows the newest lines of a long output that grows, and holds the shown lines while the user reads above", () => {
  const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `step ${from + i} of the job\n`).join("");
  const [data, setData] = createSignal(lines(0, 10));
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data: data() }] }} noteKey="n" paragraphId="p" />);
  const text = () => app.container.querySelector("pre")!.textContent!;
  const box = app.container.querySelector(".output-box")!;
  Object.defineProperty(box, "scrollHeight", { value: 1000 });
  setData(lines(0, 5000));
  expect(text().startsWith("step ")).toBe(true);
  expect(text()).not.toContain("step 9 of");
  expect(text().endsWith("step 4999 of the job\n")).toBe(true);
  setData(lines(0, 12_000));
  expect(text().endsWith("step 11999 of the job\n")).toBe(true);

  box.scrollTop = 10;
  fireEvent.scroll(box);
  const first = text().split("\n")[0];
  setData(lines(0, 20_000));
  expect(text().split("\n")[0]).toBe(first);

  fireEvent.click(app.getByText("Show all output"));
  expect(text()).toBe(lines(0, 20_000));
});

it("shows the start of a new run after a long output", () => {
  const [data, setData] = createSignal("");
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data: data() }] }} noteKey="n" paragraphId="p" />);
  setData("old line\n".repeat(10_000));
  setData("new line\n");
  expect(app.container.querySelector("pre")!.textContent).toBe("new line\n");
  expect(app.queryByText("Show all output")).toBeNull();
});

it("keeps the filter of a table when a running cell sends more rows", () => {
  const [data, setData] = createSignal("city\nHue\nHanoi\n");
  const app = render(() => <ResultView results={{ msg: [{ type: "TABLE", data: data() }] }} noteKey="n" paragraphId="stream" />);
  const filter = () => app.getByLabelText("Filter results") as HTMLInputElement;
  fireEvent.input(filter(), { target: { value: "hu" } });
  setData((old) => `${old}Huye\nDa Nang\n`);
  expect(filter().value).toBe("hu");
  expect([...app.container.querySelectorAll("tr[data-row] td")].map((td) => td.textContent)).toEqual(["Hue", "Huye"]);
});

it("follows the newest line of a text until the user scrolls up", () => {
  const [data, setData] = createSignal("line 1\n");
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data: data() }] }} noteKey="n" paragraphId="p" />);
  const box = app.container.querySelector<HTMLElement>(".output-box")!;
  let height = 0;
  Object.defineProperties(box, { scrollHeight: { get: () => height }, clientHeight: { value: 100 } });
  const grow = (lines: number) => { height = lines; setData(old => `${old}line\n`); };
  grow(500);
  expect(box.scrollTop).toBe(500);
  box.scrollTop = 200;
  fireEvent.scroll(box);
  grow(900);
  expect(box.scrollTop).toBe(200);
});

it("shows only the last state of a progress line, as a terminal does", () => {
  const data = "start\r\n\r 10%|#   |\r 50%|##  |\r100%|####|\nnext 1\rnext 2\r";
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data }] }} noteKey="n" paragraphId="p" />);
  expect(app.container.querySelector("pre")?.textContent).toBe("start\n100%|####|\nnext 2");
});

it("reveals a long log with carriage returns in steps and then in full", () => {
  const step = 64 * 1024;
  const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
  const data = lines.map(line => `10%\r50%\r${line}\r\n`).join("") + "end\r\r";
  const shown = lines.join("\n") + "\nend";
  const app = render(() => <ResultView results={{ msg: [{ type: "TEXT", data }] }} noteKey="n" paragraphId="p" />);
  const text = () => app.container.querySelector("pre")?.textContent;
  expect(text()).toBe(shown.slice(0, step));
  fireEvent.click(app.getByText("Show more output"));
  expect(text()).toBe(shown.slice(0, 2 * step));
  fireEvent.click(app.getByText("Show all output"));
  expect(text()).toBe(shown);
  expect(app.queryByText("Show all output")).toBeNull();
});

it("reads a temporary disk snapshot by page and releases it on close", async () => {
  vi.stubGlobal("Worker", class { postMessage() {} terminate() {} });
  invoke.mockReset().mockResolvedValue(undefined).mockResolvedValueOnce([12, 2]).mockResolvedValueOnce("001\tfirst\n").mockResolvedValueOnce("002\tlast");
  try {
    const app = mount("id\tname\n" + "001\tfirst\n".repeat(100001));
    fireEvent.click(app.getByText("Disk view"));
    await app.findByText("first");
    fireEvent.click(app.getByText("Next"));
    await app.findByText("last");
    expect(invoke).toHaveBeenCalledWith("result_page", { id: 12, page: 1 });
    app.unmount();
    expect(invoke).toHaveBeenLastCalledWith("close_result", { id: 12 });
  } finally { vi.unstubAllGlobals(); invoke.mockReset(); }
});

it("ignores outdated grid replies and releases the worker when the result closes", () => {
  const postMessage = vi.fn();
  const terminate = vi.fn();
  let reply!: (revision: number, offsets: number[]) => void;
  vi.stubGlobal("Worker", class {
    postMessage = postMessage;
    terminate = terminate;
    onmessage!: (event: unknown) => void;
    constructor() {
      reply = (revision, offsets) => this.onmessage({ data: { revision, offsets: new Uint32Array(offsets) } });
    }
  });
  try {
    const app = mount("id\nold\nnew\n" + "x".repeat(1_000_000));
    const first = postMessage.mock.lastCall![0];
    fireEvent.input(app.getByLabelText("Filter results"), { target: { value: "n" } });
    fireEvent.input(app.getByLabelText("Filter results"), { target: { value: "ne" } });
    fireEvent.input(app.getByLabelText("Filter results"), { target: { value: "new" } });
    expect(postMessage).toHaveBeenCalledOnce();
    reply(first.revision, [3, 6]);
    expect(app.container.querySelector("tr[data-row]")).toBeNull();
    expect(postMessage).toHaveBeenCalledTimes(2);
    const latest = postMessage.mock.lastCall![0];
    expect(latest.query).toBe("new");
    expect(latest.data).toBeUndefined();
    reply(latest.revision, [7, 10]);
    reply(first.revision, [3, 6]);
    expect(app.container.querySelector("td")?.textContent).toBe("new");
    app.unmount();
    expect(terminate).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it("copies a rectangle in display order and ignores empty cells and text in decimal statistics", () => {
  const { container, getByText } = mount("a\tb\tc\nx\t0.1\t\nz\tna\t0.2");
  const cells = container.querySelectorAll("td");
  fireEvent.mouseDown(cells[5]);
  fireEvent.mouseOver(cells[1], { buttons: 1 });
  expect(container.querySelectorAll("td.marked")).toHaveLength(4);
  expect(getByText("2 × 2 · Numbers: 2 · Sum: 0.3 · Average: 0.15")).toBeTruthy();
  fireEvent.click(getByText("Copy selection"));
  expect(copy).toHaveBeenLastCalledWith("0.1\t\nna\t0.2");
});

it("copies only selected headers and rows and preserves duplicate JSON keys", () => {
  const { container, getByLabelText } = mount("skip\tid\tid\tid_2\nx\t001\tnull\t\ny\t2\t3\t4");
  const cells = container.querySelectorAll("td");
  fireEvent.mouseDown(cells[3]);
  fireEvent.mouseDown(cells[1], { shiftKey: true });
  const menu = getByLabelText("Copy selection as") as HTMLSelectElement;
  expect(menu.value).toBe("");
  fireEvent.change(menu, { target: { value: "JSON objects" } });
  expect(JSON.parse(copy.mock.calls.at(-1)![0])).toEqual([{ id: "001", id_3: "null", id_2: "" }]);
  expect(menu.value).toBe("");
  fireEvent.change(menu, { target: { value: "Python list" } });
  expect(JSON.parse(copy.mock.calls.at(-1)![0])).toEqual([["001", "null", ""]]);
});

it.each([["id", "ID"], ["id", ""], ["id", "${name}"]])("rejects invalid Spark INSERT headers %s and %s", (a, b) => {
  expect(() => selectionExport("Spark SQL INSERT", [a, b], [["1", "2"]])).toThrow(/distinct/);
});

it("escapes pipe characters and markup in Markdown", () => {
  const { container, getByLabelText } = mount("a|b\n<x>*");
  fireEvent.mouseDown(container.querySelector("td")!);
  fireEvent.change(getByLabelText("Copy selection as"), { target: { value: "Markdown" } });
  expect(copy).toHaveBeenLastCalledWith("| a\\|b |\n| --- |\n| &lt;x&gt;\\* |");
});

it("copies Spark INSERT text without running it", () => {
  const { container, getByLabelText } = mount("a`b\tcode\nO'Brien\t001");
  const cells = container.querySelectorAll("td");
  fireEvent.mouseDown(cells[0]);
  fireEvent.mouseDown(cells[1], { shiftKey: true });
  fireEvent.change(getByLabelText("Copy selection as"), { target: { value: "Spark SQL INSERT" } });
  expect(copy).toHaveBeenLastCalledWith("INSERT INTO `target_table` (`a``b`, `code`) VALUES\n(decode(unhex('4f27427269656e'), 'UTF-8'), '001');");
});

it("extends by keyboard and shift-click and clears stale selection after sorting", () => {
  const { container } = mount("a\tb\nz\t1\na\t2");
  const table = container.querySelector("table")!;
  const cells = table.querySelectorAll("td");
  fireEvent.mouseDown(cells[0]);
  fireEvent.keyDown(table, { key: "ArrowRight", shiftKey: true });
  fireEvent.keyDown(table, { key: "c", metaKey: true });
  expect(copy).toHaveBeenLastCalledWith("z\t1");
  fireEvent.mouseDown(cells[3], { shiftKey: true });
  expect(table.querySelectorAll(".marked")).toHaveLength(4);
  fireEvent.click(table.querySelector("th")!);
  expect(container.querySelector(".range-status")).toBeNull();
});

it("starts a keyboard selection on the first cell and restarts it after Escape", () => {
  const { container } = mount("a\tb\n1\t2");
  const table = container.querySelector("table")!;
  table.focus();
  for (const key of ["ArrowDown", "ArrowRight"]) {
    fireEvent.keyDown(table, { key });
    expect(table.querySelector(".marked")?.textContent).toBe("1");
    fireEvent.keyDown(table, { key: "Escape" });
    expect(table.querySelector(".marked")).toBeNull();
  }
});

it.each(["1\n-1e20", "-1e20\n1"])("keeps small values when large values cancel: %s", values => {
  const { container, getByText } = mount(`a\n1e20\n${values}`);
  const cells = container.querySelectorAll("td");
  fireEvent.mouseDown(cells[0]);
  fireEvent.mouseDown(cells[2], { shiftKey: true });
  expect(getByText(/Sum: 1 · Average: 0.333333333333/)).toBeTruthy();
});

it("does not stall when a long text cell starts with digits", () => {
  const { container } = mount(`a\n${"9".repeat(100000)}x`);
  const start = performance.now();
  fireEvent.mouseDown(container.querySelector("td")!);
  expect(performance.now() - start).toBeLessThan(500);
  expect(container.querySelector(".range-status")?.textContent).not.toContain("Sum");
});

it.each([
  ["%spark.pyspark\nnumber = 5\nprint(number / 0)", "Fail to execute line 3: print(number / 0)\nZeroDivisionError: division by zero"],
  ["%spark.sql\nSELECT id,\nmissing\nFROM range(3)", "Error happens in sql: \nSELECT id,\nmissing\nFROM range(3)\norg.apache.spark.sql.AnalysisException: bad column; line 3 pos 0;"],
])("links an error to the matching line of %s", (source, data) => {
  const select = vi.fn();
  const { getByText } = render(() => <ResultView results={{ code: "ERROR", msg: [{ data }] }}
    source={source} noteKey="n" paragraphId="p" select={select} />);
  fireEvent.click(getByText("Go to line 3"));
  const [from, to, expected] = select.mock.calls[0];
  expect(expected).toBe(source);
  expect(source.slice(from, to)).toBe(source.split("\n")[2]);
});

it.each([
  ["UNRESOLVED_COLUMN.WITH_SUGGESTION", "column names"],
  ["AMBIGUOUS_REFERENCE", "table alias"],
  ["TABLE_OR_VIEW_NOT_FOUND", "catalog"],
  ["DATATYPE_MISMATCH.BINARY_OP_DIFF_TYPES", "input types"],
  ["DIVIDE_BY_ZERO", "denominator"],
])("shows a specific check for Spark %s", (code, hint) => {
  const data = `Job failed\nCaused by: org.apache.spark.sql.AnalysisException: [${code}] failure`;
  const ui = render(() => <ResultView results={{ code: "ERROR", msg: [{ data }] }} noteKey="n" paragraphId="p" />);
  expect(ui.container.querySelector(".note-failure")?.textContent).toContain(hint);
});

it("shows an error of one line one time, with a hint for a missing interpreter", () => {
  const data = "Interpreter nosuch not found";
  const ui = render(() => <ResultView results={{ code: "ERROR", msg: [{ type: "TEXT", data }] }} noteKey="n" paragraphId="p" />);
  expect(ui.container.textContent!.split(data)).toHaveLength(2);
  expect(ui.container.querySelector(".note-failure")!.textContent).toContain("Select a different interpreter");
});

it("does not link a stale Python error to different code", () => {
  const { queryByText } = render(() => <ResultView results={{ code: "ERROR", msg: [{ data: "Fail to execute line 2: old()" }] }}
    source={"%pyspark\nfixed()"} noteKey="n" paragraphId="p" select={vi.fn()} />);
  expect(queryByText(/Go to line/)).toBeNull();
});

it("draws the filtered series and releases the canvas on return to the table", async () => {
  const { getByText, getByLabelText } = mount("name\tvalue\none\t1\ntwo\t2");
  fireEvent.input(getByLabelText("Filter results"), { target: { value: "two" } });
  fireEvent.click(getByText("Bar"));
  await waitFor(() => expect(chart.setOption).toHaveBeenCalledWith(expect.objectContaining({
    series: [expect.objectContaining({ type: "bar", name: "value", data: [2] })],
  })));
  fireEvent.click(getByText("Table"));
  expect(chart.dispose).toHaveBeenCalledOnce();
});

async function clickSaveImage(headers: string) {
  chart.getDataURL.mockReturnValue("data:image/png;base64,iVBORw0KGgo=");
  const { getByText } = mount(`${headers}\nMon\t1`);
  fireEvent.click(getByText("Bar"));
  const button = getByText("Save image") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  await waitFor(() => expect(button.disabled).toBe(false));
}

const savedMessages = () => messages().filter(message => message.text === "Saved the chart");

it("saves the chart as an image with a safe file name", async () => {
  invoke.mockReset().mockResolvedValue(true);
  const before = savedMessages().length;
  await clickSaveImage("day/hour\tsum:a\\b");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("save_png", { name: "sum-a-b by day-hour.png", data: "iVBORw0KGgo=" });
  expect(savedMessages()).toHaveLength(before + 1);
});

it("shows no success message when the user closes the image dialog", async () => {
  invoke.mockReset().mockResolvedValue(false);
  const before = savedMessages().length;
  await clickSaveImage("day\tcount");
  expect(invoke).toHaveBeenCalledOnce();
  expect(savedMessages()).toHaveLength(before);
});

it("splits a chart by a column, and keeps the choice for the next run", async () => {
  const show = () => render(() => <ResultView noteKey="n" paragraphId="chart-split"
    results={{ msg: [{ type: "TABLE", data: "day\tamount\tcountry\nmon\t1\tvn\nmon\t2\tus\ntue\t3\tvn" }] }} />);
  const drawn = () => chart.setOption.mock.calls.at(-1)?.[0];
  const first = show();
  fireEvent.click(first.getByText("Bar"));
  fireEvent.change(first.getByLabelText("Split by"), { target: { value: "2" } });
  const split = { xAxis: { data: ["mon", "tue"] }, series: [{ name: "vn", data: [1, 3] }, { name: "us", data: [2, null] }] };
  await waitFor(() => expect(drawn()).toMatchObject(split));
  first.unmount();
  chart.setOption.mockClear();
  show();
  await waitFor(() => expect(drawn()).toMatchObject(split));
});

it("leaves missing and invalid chart values empty instead of showing false zeros", async () => {
  const ui = mount("x\ty\na\t0\nb\t \nc\tNaN\nd\ne\tInfinity\nf\t-4");
  fireEvent.click(ui.getByText("Line"));
  await waitFor(() => expect(chart.setOption.mock.calls.at(-1)?.[0].series[0].data).toEqual([0, null, null, null, null, -4]));
});

it("draws a chart in the order of the table, also for one column", async () => {
  const show = (id: string, data: string) =>
    render(() => <ResultView results={{ msg: [{ type: "TABLE", data }] }} noteKey="n" paragraphId={id} />);
  const drawn = () => chart.setOption.mock.calls.at(-1)?.[0];
  const sorted = show("chart-sorted", "day\tn\n10\t30\n2\t10\n3\t20");
  fireEvent.click(sorted.getByText("day", { selector: "th *, th" }));
  fireEvent.click(sorted.getByText("Line"));
  await waitFor(() => expect(drawn()).toMatchObject({ xAxis: { data: ["2", "3", "10"] }, series: [{ data: [10, 20, 30] }] }));
  fireEvent.click(sorted.getByText("Table"));
  expect(sorted.container.querySelector("tbody tr")?.textContent).toContain("210");
  sorted.unmount();
  const single = show("chart-single", "count\n10\n20");
  fireEvent.click(single.getByText("Bar"));
  await waitFor(() => expect(drawn().series[0].data).toEqual([10, 20]));
  single.unmount();
  show("chart-single", "count\tn\n10\t1\n20\t2");
  await waitFor(() => expect(drawn().series[0].data).toEqual([1, 2]));
});

it("fits a chart to its pane and names the values in the tooltip", async () => {
  let resized: (entries: unknown[]) => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof resized) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  try {
    const { getByText } = mount("day\tamount\nMon\t1");
    fireEvent.click(getByText("Bar"));
    await waitFor(() => expect(chart.setOption.mock.calls.at(-1)?.[0]).toMatchObject({
      tooltip: { trigger: "axis", renderMode: "richText" }, series: [{ name: "amount" }],
    }));
    resized([{ contentRect: { width: 0 } }]);
    expect(chart.resize).not.toHaveBeenCalled();
    resized([{ contentRect: { width: 300 } }]);
    expect(chart.resize).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it("samples the full chart range including its last point on request", async () => {
  const ui = mount("x\ty\n" + Array.from({ length: 10001 }, (_, i) => `${i}\t${i}`).join("\n"));
  fireEvent.click(ui.getByText("Line"));
  fireEvent.change(ui.getByLabelText("Chart preview"), { target: { value: "spread" } });
  await waitFor(() => expect(chart.setOption.mock.calls.at(-1)?.[0].series[0].data.at(-1).value).toBe(10000));
  const values = chart.setOption.mock.calls.at(-1)?.[0].series[0].data;
  expect(values).toHaveLength(5000);
  expect(values[0].value).toBe(0);
  expect(ui.getByText(`Sample of ${(5000).toLocaleString()} of ${(10001).toLocaleString()} rows`)).toBeTruthy();
});

it("uses the worker order and labels the chart limit on large tables", async () => {
  const terminate = vi.fn();
  vi.stubGlobal("Worker", class {
    terminate = terminate;
    onmessage!: (event: unknown) => void;
    postMessage({ revision }: { revision: number }) {
      const offsets = new Uint32Array(5001 * 2);
      for (let i = 0; i < 5001; i++) offsets.set([8, 11], 2 * i);
      queueMicrotask(() => this.onmessage({ data: { revision, offsets } }));
    }
  });
  try {
    const ui = mount("x\ty\na\t1\nb\t2\n" + "z\t9\n".repeat(250000));
    fireEvent.click(ui.getByText("Bar"));
    await waitFor(() => expect(chart.setOption.mock.calls.at(-1)?.[0].series[0].data).toEqual([5000 * 2]));
    expect(ui.getByText(new RegExp(`First ${(5000).toLocaleString()} of ${(5001).toLocaleString()} rows`))).toBeTruthy();
    expect(terminate).not.toHaveBeenCalled();
    ui.unmount();
    expect(terminate).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it("jumps to page 1000 and sorts and filters across the complete result", () => {
  const rows = Array.from({ length: 100000 }, (_, i) => `${99999 - i}\trow_${i}`);
  const { container, getByLabelText, getByText } = mount("id\tname\n" + rows.join("\n"));
  const page = getByLabelText<HTMLInputElement>("Go to page");
  expect(getByText(`of ${(1000).toLocaleString()}`)).toBeTruthy();
  fireEvent.change(page, { target: { value: "1000" } });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(100);
  expect(container.querySelector("tbody tr:last-child td")?.textContent).toBe("0");
  fireEvent.click(container.querySelector("th")!);
  expect(page.value).toBe("1");
  expect(container.querySelector("tbody tr:last-child td")?.textContent).toBe("99");
  fireEvent.change(page, { target: { value: "1001" } });
  expect(page.value).toBe("1");
  fireEvent.input(getByLabelText("Filter results"), { target: { value: "row_54321" } });
  expect(container.querySelector("td")?.textContent).toBe("45678");
});

it("renders one page, then filters the selected column across all pages", () => {
  const data = Array.from({ length: 110 }, (_, i) => `match\t${i === 109 ? "Match" : i}`);
  const { container, getByText, getByLabelText } = mount(`name\tvalue\n${data.join("\n")}`);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(100);
  fireEvent.click(getByText("Next"));
  expect(container.querySelectorAll("tbody tr")).toHaveLength(10);
  fireEvent.change(getByLabelText("Filter column"), { target: { value: "1" } });
  fireEvent.input(getByLabelText("Filter results"), { target: { value: "match" } });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(container.querySelector("tbody")?.textContent).toContain("Match");
});

it("exports matching rows in sort order and escapes quotes and spreadsheet formulas", async () => {
  const { getByText, getByLabelText } = mount('key\tcost\nz\t-4\nb\t"hi",1\nother\t9\na\t=1+1');
  fireEvent.input(getByLabelText("Filter results"), { target: { value: "1" } });
  fireEvent.click(getByText("key", { selector: "th" }));
  fireEvent.click(getByText("Export CSV"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("export_result_csv", { csv: 'key,cost\r\na,"\'=1+1"\r\nb,"""hi"",1"' }));
});

it("aborts a large export on close instead of publishing more batches", async () => {
  const pending = Promise.withResolvers<void>();
  invoke.mockClear().mockResolvedValueOnce(7).mockReturnValueOnce(pending.promise);
  const app = mount("id\n" + "001\n".repeat(10001));
  fireEvent.click(app.getByText("Export CSV"));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  app.unmount();
  pending.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(invoke).toHaveBeenLastCalledWith("finish_export", { id: 7, commit: false });
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("exports one header and preserves the rows across a CSV batch boundary", async () => {
  invoke.mockClear().mockResolvedValueOnce(0);
  const app = mount("id\tvalue\n" + "001\t-2\n".repeat(10000) + "002\t=1+1");
  fireEvent.click(app.getByText("Export CSV"));
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("finish_export", { id: 0, commit: true }));
  expect(invoke.mock.calls.map(([method]) => method)).toEqual(["start_csv", "append_export", "append_export", "finish_export"]);
  const lines = invoke.mock.calls.slice(1, 3).map(([, args]) => args.text).join("").split("\r\n");
  expect(lines).toHaveLength(10002);
  expect(lines[0]).toBe("id,value");
  expect(lines.slice(-2)).toEqual(["001,-2", "002,\"'=1+1\""]);
});

it("fits the column widths to the content, also when a row is short", () => {
  const { container } = mount(`n\tcity\tend\n10\n42\t${"x".repeat(20)}\tz`);
  const widths = [...container.querySelectorAll("th")].slice(0, 2).map((th) => th.style.width);
  expect(widths).toEqual(["80px", "168px"]);
});

it("fits the column widths of a large result to its first rows", () => {
  vi.stubGlobal("Worker", class { postMessage() {} terminate() {} });
  try {
    const { container } = mount(`n\tcity\tend\n${`10\t${"x".repeat(20)}\tz\n`.repeat(50_000)}`);
    const widths = [...container.querySelectorAll("th")].slice(0, 2).map((th) => th.style.width);
    expect(widths).toEqual(["80px", "168px"]);
  } finally { vi.unstubAllGlobals(); }
});

it("freezes leading columns and releases them without changing the data", () => {
  const { container, getByLabelText } = mount("a\tb\tc\n1\t2\t3");
  fireEvent.change(getByLabelText("Freeze columns"), { target: { value: "2" } });
  expect(container.querySelectorAll("th.frozen")).toHaveLength(2);
  expect(container.querySelectorAll<HTMLElement>("td.frozen")[1].style.left).toBe("80px");
  fireEvent.change(getByLabelText("Freeze columns"), { target: { value: "0" } });
  expect(container.querySelector(".frozen")).toBeNull();
});

it("keeps a column width free for scrolling when the grid narrows", () => {
  let resize!: (entries: { contentRect: { width: number } }[]) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof resize) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  try {
    const { container, getByLabelText } = mount("a\tb\tc\td\n1\t2\t3\t4");
    fireEvent.change(getByLabelText("Freeze columns"), { target: { value: "3" } });
    resize?.([{ contentRect: { width: 250 } }]);
    expect(container.querySelectorAll("td.frozen")).toHaveLength(1);
    resize([{ contentRect: { width: 200 } }]);
    expect(container.querySelector(".frozen")).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

it("copies filtered pages in multi-column order without merging duplicate headers", () => {
  const rows = Array.from({ length: 100 }, () => "group z\tlast");
  const { container, getByText, getByLabelText } = mount(`x\tx\n${rows.join("\n")}\ngroup a\tb\ngroup a\ta\nother\tc`);
  fireEvent.input(getByLabelText("Filter results"), { target: { value: "group" } });
  const headers = container.querySelectorAll("th");
  fireEvent.click(headers[0]);
  fireEvent.click(headers[1], { shiftKey: true });
  expect(headers[1].textContent).toContain("↑2");
  fireEvent.click(getByText("Copy JSON"));
  const result = JSON.parse(copy.mock.lastCall![0]);
  expect(result.columns).toEqual(["x", "x"]);
  expect(result.rows).toHaveLength(102);
  expect(result.rows.slice(0, 2)).toEqual([["group a", "a"], ["group a", "b"]]);
});

it("uses the theme colors for terminal output", () => {
  const { getByText } = render(() => <ResultView results={{ msg: [{ type: "TEXT", data: "\x1b[31mred\x1b[0m" }] }} noteKey="n" paragraphId="p" />);
  expect(getByText("red").style.color).toBe("rgb(248, 81, 73)");
});

it("does not carry an open color into the next output", () => {
  const { container } = render(() => <ResultView results={{ msg: [
    { type: "TEXT", data: "\x1b[31mopen" }, { type: "TEXT", data: "plain" },
  ] }} noteKey="n" paragraphId="p" />);
  const [first, second] = container.querySelectorAll("pre");
  expect(first.querySelector("span")).toBeTruthy();
  expect(second.innerHTML).toBe("plain");
});

it("fits an HTML output that is shorter than the default frame", () => {
  const { getByTitle } = render(() => <ResultView results={{ msg: [{ type: "HTML", data: "<p>one line</p>" }] }} noteKey="n" paragraphId="p" />);
  const frame = getByTitle("HTML result") as HTMLIFrameElement;
  Object.defineProperty(frame.contentDocument!.documentElement, "scrollHeight", { value: 150 });
  Object.defineProperty(frame.contentDocument!.body, "scrollHeight", { value: 40 });
  fireEvent.load(frame);
  expect(frame.style.height).toBe("40px");
});

it("keeps an HTML output when the user clicks a link in it", () => {
  const { container } = render(() => <ResultView results={{ msg: [
    { type: "HTML", data: '<a href="http://spark:4040/jobs">jobs</a><a target="_self" href="#part">part</a><svg><a href="http://spark:4040/sql"></a></svg>' },
  ] }} noteKey="n" paragraphId="p" />);
  const frame = container.querySelector("iframe")!;
  frame.contentDocument!.body.innerHTML = frame.srcdoc;
  fireEvent.load(frame);
  // The Rust side gets the link only when it asks for a new window.
  expect(frame.getAttribute("sandbox")).toContain("allow-popups");
  expect([...frame.contentDocument!.querySelectorAll("a")].map(link => link.getAttribute("target"))).toEqual(["_blank", "_blank", "_blank"]);
});

function mountHtml(data: string) {
  const onMouse = vi.fn();
  const onKey = vi.fn((e: Event) => e.preventDefault());
  const { container } = render(() => (
    <div on:click={onMouse} on:dblclick={onMouse} on:mousedown={onMouse} on:contextmenu={onMouse} on:keydown={onKey}>
      <ResultView results={{ msg: [{ type: "HTML", data }] }} noteKey="n" paragraphId="p" />
    </div>
  ));
  const frame = container.querySelector("iframe")!;
  fireEvent.load(frame);
  return { frame, body: frame.contentDocument!.body, onMouse, onKey };
}

it("blocks the scripts of an HTML output, but not the listeners of the app", () => {
  const { frame } = mountHtml("<script>1</script>");
  // WebKit calls no listener in a frame that does not allow scripts.
  expect(frame.getAttribute("sandbox")).toContain("allow-scripts");
  const [policy] = new DOMParser().parseFromString(frame.srcdoc, "text/html").head.children;
  expect(policy.getAttribute("http-equiv")).toBe("Content-Security-Policy");
  expect(policy.getAttribute("content")).toContain("script-src 'none'");
});

it("sends the mouse events of an HTML output to the cell", () => {
  const { frame, body, onMouse } = mountHtml("<p>text</p>");
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 200, 400, 50));
  for (const type of ["mousedown", "click", "dblclick", "contextmenu"]) {
    body.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 7, clientY: 8 }));
    expect(onMouse).toHaveBeenLastCalledWith(expect.objectContaining({ type, clientX: 107, clientY: 208 }));
  }
});

it("sends the keys of an HTML output to the app, but keeps the key that selects all its text", () => {
  const { body, onKey } = mountHtml("<p>text</p>");
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true });
    body.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(press("k")).toBe(true);
  expect(onKey).toHaveBeenLastCalledWith(expect.objectContaining({ key: "k", metaKey: true }));
  expect(press("a")).toBe(false);
  expect(onKey).toHaveBeenCalledTimes(1);
});

it("gives a transparent image of an HTML output a white background", () => {
  const { container } = render(() => <ResultView results={{ msg: [{ type: "HTML", data: "<p>plot</p>" }] }} noteKey="n" paragraphId="p" />);
  expect(container.querySelector("iframe")!.srcdoc).toContain('img[src^="data:image/png"]{background:#fff}');
});

it("keeps the paging controls outside the scrolling rows", () => {
  const { container } = mount("id\n1");
  expect(container.querySelector(".result-paging")).toBeTruthy();
  expect(container.querySelector(".table-wrap .result-paging")).toBeNull();
});

it("extends body rows below the column chooser", () => {
  const { container } = mount("id\tname\n1\tone");
  const cells = container.querySelectorAll<HTMLTableCellElement>("tbody td");
  expect([...cells].map(cell => cell.colSpan)).toEqual([1, 2]);
});

it("stops fitting an HTML output that grows with its frame", () => {
  let resize!: (entries: { contentRect: { width: number } }[]) => void;
  let observing = false;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof resize) { resize = callback; }
    observe() { observing = true; }
    disconnect() { observing = false; }
  });
  try {
    const { container } = render(() => <ResultView results={{ msg: [
      { type: "HTML", data: '<div style="height:100vh;padding:16px">output</div>' },
    ] }} noteKey="n" paragraphId="p" />);
    const frame = container.querySelector("iframe")!;
    Object.defineProperty(frame.contentDocument!.body, "scrollHeight", { get: () => (parseInt(frame.style.height) || 150) + 32 });
    fireEvent.load(frame);
    for (let i = 0; i < 5 && observing; i++) resize([{ contentRect: { width: 400 } }]);
    expect(frame.style.height).toBe("182px");
  } finally { vi.unstubAllGlobals(); }
});

it("keeps the chart and its columns when a new run replaces the result", () => {
  const table = (data: string) => ({ code: "SUCCESS", msg: [{ type: "TABLE", data }] });
  const [results, setResults] = createSignal(table("day\tcount\ttotal\nMon\t1\t5"));
  const app = render(() => <ResultView results={results()} noteKey="chart-note" paragraphId="p1" />);
  fireEvent.click(app.getByText("Line"));
  fireEvent.change(app.getByDisplayValue("Y: count"), { target: { value: "2" } });

  setResults(table("day\tcount\ttotal\nTue\t2\t6"));
  expect(app.getByText("Line").classList).toContain("active");
  expect(app.getByDisplayValue("Y: total")).toBeTruthy();

  setResults(table("city\tcount\nHue\t2"));
  expect(app.getByDisplayValue("X: city")).toBeTruthy();
  expect(app.getByDisplayValue("Y: count")).toBeTruthy();
});

it("aligns a column to the right only when it has a number and no other text", () => {
  const { container } = mount("name\tcount\tmixed\tempty\tmissing\nx\t1\t2\t\tnull\ny\tNULL\t-\t\tNaN\nz\t-3.5e2\t4\t\t\nw\tnan\t4\t\tnull");
  const numeric = (selector: string) => [...container.querySelectorAll(selector)].map(el => el.classList.contains("num"));
  expect(numeric("thead th:not(.th-chooser)")).toEqual([false, true, false, false, false]);
  expect(numeric("tbody tr:first-child td")).toEqual([false, true, false, false, false]);
});

it("uses the first column with numbers as the values of a new chart", () => {
  const app = mount("day\tcity\tcount\nMon\tHue\t4\nTue\tHanoi\t7");
  fireEvent.click(app.getByText("Bar"));
  expect(app.getByDisplayValue("X: day")).toBeTruthy();
  expect(app.getByDisplayValue("Y: count")).toBeTruthy();
});

it("shows the server message about a cut output as a note of the app", () => {
  const data = '<div class="result-alert alert-warning" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close">'
    + '<span aria-hidden="true">&times;</span></button><strong>Output is truncated</strong> to 102400 bytes. '
    + "Learn more about <strong>ZEPPELIN_INTERPRETER_OUTPUT_LIMIT</strong></div>";
  const app = render(() => <ResultView results={{ msg: [{ type: "HTML", data }] }} noteKey="n" paragraphId="cut" />);
  expect(app.container.querySelector("iframe")).toBeNull();
  expect(app.getByText(new RegExp(`Zeppelin cut the output at ${(102400).toLocaleString()} bytes`))).toBeTruthy();
});

it("keeps the shown columns of a chart when a later run has no numbers in them", () => {
  const table = (data: string) => ({ msg: [{ type: "TABLE", data }] });
  const [results, setResults] = createSignal(table("day\tsales\tstock\nMon\t4\t9"));
  const app = render(() => <ResultView results={results()} noteKey="n" paragraphId="kept-default" />);
  fireEvent.click(app.getByText("Bar"));
  expect(app.getByDisplayValue("Y: sales")).toBeTruthy();
  setResults(table("day\tsales\tstock\nTue\tnull\t7"));
  expect(app.getByDisplayValue("Y: sales")).toBeTruthy();
});

it("does not use the only column with numbers as the labels of a new chart", () => {
  const app = mount("total\tcity\n4\tHue\n7\tHanoi");
  fireEvent.click(app.getByText("Bar"));
  expect(app.getByDisplayValue("X: city")).toBeTruthy();
  expect(app.getByDisplayValue("Y: total")).toBeTruthy();
});

it("shows the row limit of the server and the name of its setting", () => {
  const data = '<div class="result-alert alert-warning" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close">'
    + '<span aria-hidden="true">&times;</span></button><strong>Output is truncated</strong> to 1000 rows. '
    + "Learn more about <strong>zeppelin.spark.maxResult</strong></div>";
  const app = render(() => <ResultView results={{ msg: [{ type: "HTML", data }] }} noteKey="n" paragraphId="cut-rows" />);
  expect(app.container.querySelector("iframe")).toBeNull();
  expect(app.container.querySelector(".result-cut")!.textContent).toContain(`${(1000).toLocaleString()} rows`);
  expect(app.getByText("zeppelin.spark.maxResult")).toBeTruthy();
});

it("moves the default Y column after a new run when the user selects it as X", () => {
  const table = (data: string) => ({ msg: [{ type: "TABLE", data }] });
  const [results, setResults] = createSignal(table("day\tsales\tstock\nMon\t4\t9"));
  const app = render(() => <ResultView results={results()} noteKey="n" paragraphId="same-axis" />);
  fireEvent.click(app.getByText("Bar"));
  setResults(table("day\tsales\tstock\nTue\t5\t7"));
  fireEvent.change(app.getByDisplayValue("X: day"), { target: { value: "1" } });
  expect(app.getByDisplayValue("X: sales")).toBeTruthy();
  expect(app.getByDisplayValue("Y: stock")).toBeTruthy();
});

const SAVED_BAR = { results: { "0": { graph: {
  mode: "multiBarChart", height: 300, groups: [],
  keys: [{ name: "city", index: 1, aggr: "sum" }], values: [{ name: "stock", index: 2, aggr: "sum" }],
} } } };

it("opens a table output with the chart of the note, until the user selects another view", () => {
  const show = () => render(() => <ResultView noteKey="n" paragraphId="saved-chart" config={SAVED_BAR}
    results={{ msg: [{ type: "TABLE", data: "sales\tcity\tstock\n4\tHue\t9" }] }} />);
  const first = show();
  expect(first.getByText("Bar").classList).toContain("active");
  expect(first.getByDisplayValue("X: city")).toBeTruthy();
  expect(first.getByDisplayValue("Y: stock")).toBeTruthy();
  fireEvent.click(first.getByText("Table"));
  first.unmount();
  expect(show().getByText("Table").classList).toContain("active");
});

it("gives each choice of a chart and its columns to the note", () => {
  const setChart = vi.fn();
  const app = render(() => <ResultView noteKey="n" paragraphId="chosen-chart" setChart={setChart}
    results={{ msg: [{ type: "TABLE", data: "city\tsales\tstock\nHue\t4\t9" }] }} />);
  fireEvent.click(app.getByText("Line"));
  fireEvent.change(app.getByDisplayValue("Y: sales"), { target: { value: "2" } });
  const x = { index: 0, header: "city" };
  expect(setChart.mock.calls).toEqual([
    [0, { mode: "Line", x, y: { index: 1, header: "sales" } }], [0, { mode: "Line", x, y: { index: 2, header: "stock" } }],
  ]);
});

it("opens the chart of the note when the headers of a running cell arrive", () => {
  const [results, setResults] = createStore({ msg: [{ type: "TABLE" as const, data: "" }] });
  const app = render(() => <ResultView results={results} noteKey="n" paragraphId="saved-chart-late" config={SAVED_BAR} />);
  expect(app.getByText("Table").classList).toContain("active");
  setResults("msg", 0, "data", "sales\tcity\tstock\n4\tHue\t9");
  expect(app.getByText("Bar").classList).toContain("active");
  expect(app.getByDisplayValue("Y: stock")).toBeTruthy();
  setResults("msg", [{ type: "TABLE", data: "" }]);
  setResults("msg", [{ type: "TABLE", data: "sales\tcity\tstock\n5\tHue\t8" }]);
  expect(app.getByText("Bar").classList).toContain("active");
});

it("keeps the columns of a chart when the next run sends an empty table before its rows", () => {
  const config = { results: { "0": { graph: {
    mode: "multiBarChart", keys: [{ name: "city", index: 1 }], values: [{ name: "stock", index: 2 }], groups: [{ name: "day", index: 3 }],
  } } } };
  const data = "sales\tcity\tstock\tday\n4\tHue\t9\tMon";
  const [results, setResults] = createStore({ msg: [{ type: "TABLE" as const, data }] });
  const app = render(() => <ResultView results={results} noteKey="n" paragraphId="chart-empty-run" config={config} />);
  const expectColumns = () => {
    expect(app.getByText("Line").classList).toContain("active");
    expect(app.getByDisplayValue("X: city")).toBeTruthy();
    expect(app.getByDisplayValue("Y: stock")).toBeTruthy();
    expect(app.getByDisplayValue("Split: day")).toBeTruthy();
  };
  fireEvent.click(app.getByText("Line"));
  setResults("msg", [{ type: "TABLE", data: "" }]);
  setResults("msg", 0, "data", data);
  expectColumns();
  setResults("msg", [{ type: "TABLE", data: "" }]);
  setResults("msg", [{ type: "TABLE", data }]);
  expectColumns();
});

it("opens the table when the Y column of the saved chart has no number, until the user selects a chart", () => {
  const show = (id: string, stock: string[]) => render(() => <ResultView noteKey="n" paragraphId={id} config={SAVED_BAR}
    results={{ msg: [{ type: "TABLE", data: ["sales\tcity\tstock", ...stock.map(value => `4\tHue\t${value}`)].join("\n") }] }} />);
  const usable = show("saved-some-numbers", ["N/A", "9"]);
  expect(usable.getByText("Bar").classList).toContain("active");
  usable.unmount();
  const empty = show("saved-no-numbers", ["N/A", "null", ""]);
  expect(empty.getByText("Table").classList).toContain("active");
  fireEvent.click(empty.getByText("Bar"));
  empty.unmount();
  expect(show("saved-no-numbers", ["N/A"]).getByText("Bar").classList).toContain("active");
});

it("keeps the saved chart when the user selects a Y column without numbers", () => {
  const app = render(() => <ResultView noteKey="n" paragraphId="saved-text-y" config={SAVED_BAR}
    results={{ msg: [{ type: "TABLE", data: "sales\tcity\tstock\n4\tHue\t9" }] }} />);
  fireEvent.change(app.getByDisplayValue("Y: stock"), { target: { value: "1" } });
  expect(app.getByText("Bar").classList).toContain("active");
  expect(app.getByDisplayValue("Y: city")).toBeTruthy();
});

it("reads all rows of the chart of a large result to find a number in the Y column", () => {
  const blank = `${"x".repeat(250)}\tHue\t\n`;
  const data = `sales\tcity\tstock\n${blank.repeat(1000)}4\tHue\t9\n${blank.repeat(4000)}`;
  vi.stubGlobal("Worker", class { postMessage() {} terminate() {} });
  try {
    const app = render(() => <ResultView noteKey="n" paragraphId="saved-large" config={SAVED_BAR} results={{ msg: [{ type: "TABLE", data }] }} />);
    expect(app.getByText("Bar").classList).toContain("active");
  } finally { vi.unstubAllGlobals(); }
});
