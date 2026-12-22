// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { LogChunk } from "../spark/logstate";
import LogViewer, { type LogRange } from "./LogViewer";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const chunk = (start: number, text: string, total = start + text.length): LogChunk => ({ start, end: start + text.length, total, text });
const mount = (read: (range: LogRange) => Promise<LogChunk>) =>
  render(() => <LogViewer target={() => "log"} read={read} controls={null} />);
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
