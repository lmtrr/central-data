// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import ResultView from "./ResultView";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(cleanup);

function mount(data: string) {
  return render(() => <ResultView results={{ msg: [{ type: "TABLE", data }] }} noteKey="n" paragraphId="p" />);
}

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
