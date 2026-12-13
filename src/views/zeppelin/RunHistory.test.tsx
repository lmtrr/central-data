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
  expect(container.querySelector(".note-hit")?.textContent).toContain("3.0 s (-2.0 s)");
  fireEvent.click(getByText("Slowest"));
  fireEvent.click(container.querySelector(".note-hit")!);
  expect(select).toHaveBeenCalledWith("b");
  fireEvent.click(getByText("Errors"));
  expect(container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(container.querySelector(".note-hit")?.textContent).toContain("ERROR");
});

it("shows only cancelled attempts in Stopped", () => {
  const runs = recordRuns([], [attempt("a", 1, 4, "ERROR"), attempt("b", 2, 5, "ABORT")]);
  const ui = render(() => <RunHistory runs={runs} ids={["a", "b"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.click(ui.getByText("Stopped"));
  expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(ui.container.querySelector(".note-hit")?.textContent).toContain("ABORT");
});

it("filters run history by current cell position", () => {
  const runs = recordRuns([], [attempt("a", 1, 4), attempt("b", 2, 5)]);
  const ui = render(() => <RunHistory runs={runs} ids={["b", "a"]} select={vi.fn()} close={vi.fn()} />);
  fireEvent.input(ui.getByLabelText("Filter by cell number"), { target: { value: "2" } });
  expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(ui.container.querySelector(".note-hit")?.textContent).toContain("4.0 s");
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
