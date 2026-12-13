// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import ResultView from "./ResultView";

const invoke = vi.hoisted(() => vi.fn());
const chart = vi.hoisted(() => ({ dispose: vi.fn(), setOption: vi.fn() }));
vi.mock("./charts", () => ({ init: () => chart }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(cleanup);

function mount(data: string) {
  return render(() => <ResultView results={{ msg: [{ type: "TABLE", data }] }} noteKey="n" paragraphId="p" />);
}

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
    series: [{ type: "bar", data: [2] }],
  })));
  fireEvent.click(getByText("Table"));
  expect(chart.dispose).toHaveBeenCalledOnce();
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
