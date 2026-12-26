import { beforeEach, expect, it, vi } from "vitest";
import { exportCsv } from "./csv";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => { invoke.mockReset().mockResolvedValue(true); });

async function csvOf(headers: string[], rows: string[][]): Promise<string> {
  await exportCsv(rows, headers.map((header, i) => ({ header, accessor: (row: string[]) => row[i] })));
  return invoke.mock.calls[0][1].csv;
}

it("exports a negative number in scientific notation as a number", async () => {
  expect(await csvOf(["v"], [["-1.2345678E7"], ["1.2345678E7"], ["-5"]])).toBe("v\r\n-1.2345678E7\r\n1.2345678E7\r\n-5");
});

it("keeps a row whose only value is empty, because many readers skip an empty line", async () => {
  expect(await csvOf(["v"], [["a"], [""], ["b"]])).toBe('v\r\na\r\n""\r\nb');
});

it("writes a text that a spreadsheet would run as a formula as plain text", async () => {
  expect(await csvOf(["name", "sum"], [["=1+1", "@x"], ["-2+3", "a,b"]])).toBe('name,sum\r\n"\'=1+1","\'@x"\r\n"\'-2+3","a,b"');
});
