// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { callSidecar } from "../sidecar";
import type { LogChunk } from "../spark/logstate";
import type { LogRange } from "../logFile";
import LogViewer from "./LogViewer";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => { cleanup(); vi.useRealTimers(); });

const chunk = (start: number, text: string, total = start + text.length): LogChunk => ({ start, end: start + text.length, total, text });
const mount = (read: (range: LogRange) => Promise<LogChunk>) =>
  render(() => <LogViewer target={() => "log"} reader={() => read} fileName={() => "driver.log"} controls={null} />);
const current = () => document.querySelector(".current-match")?.textContent;

it("goes to the next match with Enter and to the previous match with Shift+Enter", async () => {
  mount(async () => chunk(0, "error one\nok\nerror two\nerror three"));
  await screen.findByText("ok");
  const search = screen.getByPlaceholderText("Search");
  fireEvent.input(search, { target: { value: "ERROR" } });
  expect(document.querySelectorAll(".match")).toHaveLength(3);
  expect(current()).toBe("error one");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(current()).toBe("error two");
  fireEvent.keyDown(search, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(search, { key: "Enter", shiftKey: true });
  expect(current()).toBe("error three");
});

it("keeps the visible lines in place when earlier lines load", async () => {
  mount(async ({ offset }) => (offset === 0 ? chunk(0, "early\n", 10) : chunk(6, "late")));
  const line = await screen.findByText("late");
  const scroller = line.parentElement!;
  Object.defineProperty(scroller, "scrollHeight", { get: () => scroller.querySelectorAll(".log-line").length * 100 });
  scroller.scrollTop = 30;
  fireEvent.scroll(scroller);
  fireEvent.click(screen.getByText("Load earlier"));
  await screen.findByText("early");
  await waitFor(() => expect(scroller.scrollTop).toBe(130));
});

it("shows the new log when the server starts the file again during a follow", async () => {
  vi.useFakeTimers();
  let file = "old line 1\nold line 2\n";
  mount(async ({ offset }) => (offset === undefined
    ? chunk(0, file)
    : chunk(Math.min(offset, file.length), file.slice(offset), file.length)));
  fireEvent.click(screen.getByText("Follow"));
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("old line 2");
  file = "new line 1\n";
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("new line 1");
  expect(screen.queryByText("old line 2")).toBeNull();
  file += "new line 2\n";
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("new line 2");
});

it("scrolls to the first match while the user types, from any place of the log on the page", async () => {
  mount(async () => chunk(0, "ok\nerror one\nerror two"));
  const line = await screen.findByText("error one");
  const scroller = line.parentElement!;
  scroller.scrollTop = 100;
  scroller.getBoundingClientRect = () => ({ top: 430 }) as DOMRect;
  line.getBoundingClientRect = () => ({ top: 830 }) as DOMRect;
  fireEvent.input(screen.getByPlaceholderText("Search"), { target: { value: "error" } });
  expect(scroller.scrollTop).toBe(500);
});

it("tells that no line matches the search", async () => {
  mount(async () => chunk(0, "ok"));
  await screen.findByText("ok");
  expect(screen.queryByText("No matches")).toBeNull();
  fireEvent.input(screen.getByPlaceholderText("Search"), { target: { value: "error" } });
  expect(screen.getByText("No matches")).toBeTruthy();
});

it("keeps the current match when earlier lines load", async () => {
  mount(async ({ offset }) => (offset === 0 ? chunk(0, "error 0\n", 24) : chunk(8, "error 1\nerror 2\n", 24)));
  await screen.findByText("error 2");
  const search = screen.getByPlaceholderText("Search");
  fireEvent.input(search, { target: { value: "error" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(current()).toBe("error 2");
  fireEvent.click(screen.getByText("Load earlier"));
  await screen.findByText("error 0");
  expect(current()).toBe("error 2");
});

it("goes to the end when the follow starts, also after the user scrolled up", async () => {
  mount(async ({ offset }) => (offset === undefined ? chunk(0, "one\ntwo\n") : chunk(offset, "three\n")));
  const scroller = (await screen.findByText("one")).parentElement!;
  Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
  await waitFor(() => expect(scroller.scrollTop).toBe(1000));
  scroller.scrollTop = 30;
  fireEvent.scroll(scroller);
  fireEvent.click(screen.getByText("Follow"));
  await screen.findByText("three");
  await waitFor(() => expect(scroller.scrollTop).toBe(1000));
});

it("shows a note without the code, and no error, when YARN does not give the logs, and reads the log again with Retry", async () => {
  invoke.mockRejectedValueOnce("-32010: YARN did not give the log. Connection refused");
  invoke.mockResolvedValue(chunk(0, "ok"));
  const { container } = mount((range) => callSidecar("spark.logs", { ...range }));
  const note = await screen.findByText("YARN did not give the log. Connection refused");
  expect(note.closest(".console-note.info")).not.toBeNull();
  expect(container.querySelector(".error-banner")).toBeNull();
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByText("ok");
  expect(container.querySelector(".console-note")).toBeNull();
});

it("shows a line without its color codes and finds its level", async () => {
  mount(async () => chunk(0, "\x1b[1;31mERROR\x1b[0m bad\x1b[K"));
  const line = await screen.findByText("ERROR bad");
  expect(line.classList).toContain("error");
});

it("shows only the last state of a progress bar", async () => {
  mount(async () => chunk(0, "start\r\n[Stage 1:> (0 + 1) / 9]\r[Stage 1:> (8 + 1) / 9]\r\nend"));
  await screen.findByText("[Stage 1:> (8 + 1) / 9]");
  expect(screen.queryByText(/\(0 \+ 1\)/)).toBeNull();
});

it("reads all new text of a busy log in one follow step", async () => {
  vi.useFakeTimers();
  let file = "first\n";
  mount(async ({ byteLength, offset = 0 }) => chunk(offset, file.slice(offset, offset + byteLength), file.length));
  fireEvent.click(screen.getByText("Follow"));
  await vi.advanceTimersByTimeAsync(10);
  file += `${"x".repeat(999)}\n`.repeat(200) + "last";
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("last");
});

it("reads one part only when the user loads earlier lines during a follow", async () => {
  vi.useFakeTimers();
  const file = `${"x".repeat(999)}\n`.repeat(300);
  const read = vi.fn(async ({ byteLength, offset = file.length - byteLength }: LogRange) =>
    chunk(offset, file.slice(offset, offset + byteLength), file.length));
  mount(read);
  await vi.advanceTimersByTimeAsync(10);
  fireEvent.click(screen.getByText("Follow"));
  await vi.advanceTimersByTimeAsync(10);
  read.mockClear();
  fireEvent.click(screen.getByText("Load earlier"));
  await vi.advanceTimersByTimeAsync(10);
  expect(read).toHaveBeenCalledTimes(1);
});

it("lets the keyboard scroll the log text", async () => {
  mount(async () => chunk(0, "INFO a"));
  await screen.findByText("INFO a");
  expect(screen.getByRole("region", { name: "Log text" }).tabIndex).toBe(0);
});

it("goes from one error to the next, and then to the first one again", async () => {
  mount(async () => chunk(0, "INFO a\nERROR one\nINFO b\njava.io.IOException: two\nINFO c"));
  const next = await screen.findByTitle("Go to the next error");
  expect(next.textContent).toBe("2 errors");
  const visited = [1, 2, 3].map(() => { fireEvent.click(next); return current(); });
  expect(visited).toEqual(["ERROR one", "java.io.IOException: two", "ERROR one"]);
});

it("has no button for the next error in a log without errors", async () => {
  mount(async () => chunk(0, "INFO a"));
  await screen.findByText("INFO a");
  expect(screen.queryByTitle("Go to the next error")).toBeNull();
});

function saveTo(id: number | null) {
  const parts: string[] = [];
  invoke.mockImplementation(async (command: string, args: { text: string }) => {
    if (command === "append_export") parts.push(args.text);
    return command === "start_log" ? id : undefined;
  });
  return parts;
}
const invoked = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

it("saves the complete log, also the part that it did not load", async () => {
  invoke.mockReset();
  const parts = saveTo(4);
  const file = `first\n${"x".repeat(9_000_000)}\nlast`;
  mount(async ({ byteLength, offset = Math.max(file.length - byteLength, 0) }) =>
    chunk(offset, file.slice(offset, offset + byteLength), file.length));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(invoked("finish_export")).toEqual([{ id: 4, commit: true }]));
  expect(invoked("start_log")).toEqual([{ name: "driver.log" }]);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.join("") === file).toBe(true);
});

it("saves a log that ends in the middle of a character, because the program still writes it", async () => {
  invoke.mockReset();
  const parts = saveTo(4);
  // The server holds back the first byte of a character that is not complete.
  mount(async ({ offset }) => (offset === 4 ? chunk(4, "", 5) : chunk(0, "text", 5)));
  await screen.findByText("text");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(invoked("finish_export")).toEqual([{ id: 4, commit: true }]));
  expect(parts.join("")).toBe("text");
});

it("saves the log of the click, also when the user opens another log during the save", async () => {
  invoke.mockReset();
  const parts = saveTo(4);
  const [name, setName] = createSignal("one");
  render(() => <LogViewer target={name} fileName={name} controls={null}
    reader={() => { const text = `log ${name()}`; return async () => chunk(0, text); }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  setName("two");
  await waitFor(() => expect(invoked("finish_export")).toEqual([{ id: 4, commit: true }]));
  expect(parts.join("")).toBe("log one");
});

it("leaves no file when a part of the log cannot be read", async () => {
  invoke.mockReset();
  saveTo(4);
  mount(async ({ offset }) => {
    if (offset !== undefined) throw new Error("The server is gone");
    return chunk(0, "text");
  });
  await screen.findByText("text");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(invoked("finish_export")).toEqual([{ id: 4, commit: false }]));
});

it("marks no line as the current error after the server starts the file again", async () => {
  vi.useFakeTimers();
  let file = "INFO a\nERROR old\n";
  mount(async ({ offset }) => (offset === undefined
    ? chunk(0, file)
    : chunk(Math.min(offset, file.length), file.slice(offset), file.length)));
  await vi.advanceTimersByTimeAsync(10);
  fireEvent.click(screen.getByTitle("Go to the next error"));
  expect(current()).toBe("ERROR old");
  fireEvent.click(screen.getByText("Follow"));
  file = "INFO b\nINFO c";
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("INFO c");
  expect(current()).toBeUndefined();
});

it("does not tell that a log is empty when it could not read the log", async () => {
  mount(async () => { throw new Error("The server is gone"); });
  await screen.findByText(/The server is gone/);
  expect(screen.queryByText("No log output")).toBeNull();
});

it("starts at the first match when another log opens", async () => {
  const logs: Record<string, string> = { one: "error 1\nerror 2\nerror 3", two: "ok\nerror 4\nerror 5" };
  const [name, setName] = createSignal("one");
  render(() => <LogViewer target={name} fileName={name} controls={null}
    reader={() => { const text = logs[name()]; return async () => chunk(0, text); }} />);
  await screen.findByText("error 3");
  const search = screen.getByPlaceholderText("Search");
  fireEvent.input(search, { target: { value: "error" } });
  fireEvent.keyDown(search, { key: "Enter", shiftKey: true });
  screen.getByText("3/3");
  setName("two");
  await screen.findByText("error 5");
  screen.getByText("1/2");
  expect(current()).toBe("error 4");
});

it("keeps the error on the page between the steps of a follow, until the server answers", async () => {
  vi.useFakeTimers();
  const waiting: PromiseWithResolvers<LogChunk>[] = [];
  mount(() => {
    waiting.push(Promise.withResolvers());
    return waiting.at(-1)!.promise;
  });
  fireEvent.click(screen.getByText("Follow"));
  waiting[0].reject("The server is gone");
  await vi.advanceTimersByTimeAsync(2000);
  expect(waiting).toHaveLength(2);
  screen.getByText("The server is gone");
  waiting[1].resolve(chunk(0, "back again"));
  await vi.advanceTimersByTimeAsync(10);
  screen.getByText("back again");
  expect(screen.queryByText("The server is gone")).toBeNull();
});

const LONG_LINE = "x".repeat(9_999);

it("keeps the visible lines, the match and the error in place when a follow removes the oldest lines", async () => {
  vi.useFakeTimers();
  let file = `ERROR 0\n${`${LONG_LINE}\n`.repeat(160)}ERROR 1\nERROR 2\n${`${LONG_LINE}\n`.repeat(38)}`;
  mount(async ({ offset = 0 }) => chunk(offset, file.slice(offset), file.length));
  await vi.advanceTimersByTimeAsync(100);
  const scroller = screen.getByRole("region");
  Object.defineProperty(scroller, "scrollHeight", { get: () => scroller.querySelectorAll(".log-line").length * 100 });
  const search = screen.getByPlaceholderText("Search");
  fireEvent.input(search, { target: { value: "error" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(screen.getByText("Follow"));
  scroller.scrollTop = 15_000;
  fireEvent.scroll(scroller);

  // The new text removes "ERROR 0" and 53 long lines.
  file += `${LONG_LINE}\n`.repeat(4);
  await vi.advanceTimersByTimeAsync(2000);
  expect(screen.queryByText("ERROR 0")).toBeNull();
  expect(current()).toBe("ERROR 1");
  expect(scroller.scrollTop).toBe(15_000 - 54 * 100);

  const next = screen.getByTitle("Go to the next error");
  fireEvent.click(next);
  fireEvent.click(next);
  expect(current()).toBe("ERROR 2");
  file += `${LONG_LINE}\n`.repeat(52);
  await vi.advanceTimersByTimeAsync(2000);
  expect(current()).toBe("ERROR 2");
  expect(scroller.scrollTop).toBe(15_000 - (54 + 52) * 100);
});

it("goes to the end of a log that grew by more than the page keeps, and does not read all of it", async () => {
  vi.useFakeTimers();
  let file = "first\n";
  const read = vi.fn(async ({ byteLength, offset = Math.max(file.length - byteLength, 0) }: LogRange) =>
    chunk(offset, file.slice(offset, offset + byteLength), file.length));
  mount(read);
  fireEvent.click(screen.getByText("Follow"));
  await vi.advanceTimersByTimeAsync(10);
  file += `${"x".repeat(999)}\n`.repeat(20_000) + "last";
  read.mockClear();
  await vi.advanceTimersByTimeAsync(2000);
  screen.getByText("last");
  expect(read).toHaveBeenCalledTimes(2);
});

it("continues at the end of the shown text with Retry, and starts again when the server started the file again", async () => {
  // A byte that is not UTF-8 is one byte of the file, but three bytes in the text of the page.
  let file = "old line 1\nold \uFFFD line 2\n";
  let fails = false;
  mount(async ({ offset = 10 }) => {
    if (fails) throw "The server is gone";
    return chunk(Math.min(offset, file.length), file.slice(offset), file.length);
  });
  await screen.findByText("old \uFFFD line 2");
  const failOnce = async () => {
    fails = true;
    fireEvent.click(screen.getByText("Load earlier"));
    await screen.findByText("The server is gone");
    fails = false;
  };
  await failOnce();
  file += "old line 3\n";
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByText("old line 3");
  expect([...document.querySelectorAll(".log-line")].map((line) => line.textContent)).toEqual([" ", "old \uFFFD line 2", "old line 3", " "]);
  await failOnce();
  file = "new 1\nnew 2\nend";
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByText("old line 3")).toBeNull());
  screen.getByText("end");
});
