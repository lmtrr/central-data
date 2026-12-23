// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { recordRuns } from "../../zeppelin/execution";
import RunHistory from "./RunHistory";

afterEach(cleanup);

function attempt(id: string, start: number, seconds: number, status = "FINISHED") {
  return { id, status, dateStarted: new Date(start * 1000).toISOString(),
    dateFinished: new Date((start + seconds) * 1000).toISOString() };
}

it("compares successful attempts, filters errors and jumps to the slowest cell", () => {
  const select = vi.fn();
  const b = attempt("b", 1, 8);
  const first = recordRuns([], [attempt("a", 10, 5), b]);
  const failed = recordRuns(first, [attempt("a", 20, 1, "ERROR"), b]);
  const runs = recordRuns(failed, [attempt("a", 30, 3), b]);
  const { getByText, container } = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={select} close={vi.fn()} />);
  expect([...container.querySelectorAll(".note-hit:first-child .run-number")].map(e => e.textContent)).toEqual(["3.0 s", "-2.0 s"]);
  fireEvent.click(getByText("Slowest"));
  fireEvent.click(container.querySelector(".note-hit")!);
  expect(select).toHaveBeenCalledWith("b");
  fireEvent.click(getByText("Errors"));
  expect(container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(container.querySelector(".note-hit")?.textContent).toContain("Failed");
});

it("shows only cancelled attempts in Stopped", () => {
  const runs = recordRuns([], [attempt("a", 1, 4, "ERROR"), attempt("b", 2, 5, "ABORT")]);
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.click(ui.getByText("Stopped", { selector: "button" }));
  expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(ui.container.querySelector(".note-hit")?.textContent).toContain("Stopped");
});

it("filters run history by current cell position", () => {
  const runs = recordRuns([], [attempt("a", 1, 4), attempt("b", 2, 5)]);
  const ui = render(() => <RunHistory runs={runs} ids={["b", "a"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.input(ui.getByLabelText("Filter by cell number"), { target: { value: "2" } });
  expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(ui.container.querySelector(".note-hit")?.textContent).toContain("4.0 s");
});

it("aligns runs by start time and scales the timeline to the visible span", () => {
  const runs = recordRuns([], [attempt("a", 1, 10), attempt("b", 3, 5)]);
  const select = vi.fn();
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={select} close={vi.fn()} />);
  fireEvent.click(ui.getByText("Timeline"));
  expect(ui.getByText("First start to last finish: 10.0 s")).toBeTruthy();
  const bars = ui.container.querySelectorAll("i");
  expect(bars[1].style.marginLeft).toBe("20%");
  expect(bars[1].style.width).toBe("50%");
  fireEvent.click(bars[1]);
  expect(select).toHaveBeenCalledWith("b");
  fireEvent.input(ui.getByLabelText("Filter by cell number"), { target: { value: "2" } });
  expect(ui.container.querySelector("i")?.style.width).toBe("100%");
});

it("counts overlaps only for shared time, not touching or empty intervals", () => {
  const runs = recordRuns([], [attempt("a", 1, 4), attempt("b", 2, 1), attempt("c", 5, 1), attempt("d", 2, 0)]);
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b", "c", "d"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.click(ui.getByText("Timeline"));
  expect(ui.getAllByText(/Overlaps: 1/)).toHaveLength(2);
  expect(ui.getAllByText(/Overlaps: 0/)).toHaveLength(2);
  fireEvent.input(ui.getByLabelText("Filter by cell number"), { target: { value: "4" } });
  expect(ui.getByText("First start to last finish: 0 ms")).toBeTruthy();
});

it("summarizes attempts by cell but uses only successes for timing", () => {
  const b = attempt("b", 10, 1, "ABORT");
  const runs = recordRuns(recordRuns(recordRuns([], [attempt("a", 1, 2)]), [attempt("a", 5, 4)]),
    [attempt("a", 12, 10, "ERROR"), b]);
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.click(ui.getByText("By cell"));
  const [a, stopped] = [...ui.container.querySelectorAll(".note-hit")].map(row => [...row.children].map(e => e.textContent));
  expect(a).toEqual(["Cell 1", "2 of 3 successful", "Median 3.0 s", "Max 4.0 s"]);
  expect(stopped).toEqual(["Cell 2", "0 of 1 successful", "No successful runs"]);
});

it("compares successes with at least three earlier completed successes from the same cell", () => {
  const b = attempt("b", 1, 50);
  const runs = [2, 3, 4, 20, 3, 6].reduce<ReturnType<typeof recordRuns>>((history, seconds, i) =>
    recordRuns(history, [b, attempt("a", 10 * i, seconds, i === 3 ? "ERROR" : "FINISHED")]), []);
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.click(ui.getByText("Above median"));
  expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(ui.getByText("6.0 s")).toBeTruthy();
  expect(ui.getByText("Median 3.0 s of 4 earlier successes")).toBeTruthy();
});

it("does not add a duplicate when a stale snapshot repeats an earlier run", () => {
  const old = attempt("a", 1, 3);
  const runs = recordRuns(recordRuns([], [old]), [attempt("a", 10, 2)]);
  expect(recordRuns(runs, [old])).toHaveLength(2);
});

it("limits history, ignores repeated status events and removes deleted cells", () => {
  const cells = Array.from({ length: 120 }, (_, i) => attempt(String(i), i, 1));
  const runs = recordRuns([], cells);
  expect(runs).toHaveLength(100);
  expect(runs[0].id).toBe("119");
  expect(recordRuns(runs, cells)).toEqual(runs);
  expect(recordRuns(runs, [cells[119]])).toEqual([runs[0]]);
});

it.each([["ERROR", "FINISHED"], ["FINISHED", "ERROR"]])("preserves %s when polling reports %s before new times arrive", (old, next) => {
  const cell = attempt("a", 10, 2, old);
  let runs = recordRuns([], [cell]);
  for (const status of ["RUNNING", next]) runs = recordRuns(runs, [{ ...cell, status }]);
  runs = recordRuns(runs, [attempt("a", 25, 5, next)]);
  expect(runs.map(r => r.status)).toEqual([next, old]);
});
