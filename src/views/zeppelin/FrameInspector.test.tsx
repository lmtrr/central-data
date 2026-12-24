// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { interpreterResolver } from "../../zeppelin/interpreters";
import FrameInspector from "./FrameInspector";

it("traces simple assignments in the selected language without a job", () => {
  const run = vi.fn();
  const cells = [{ id: "a", text: '%spark.pyspark\norders = spark.table("sales.orders")\npaid = orders.filter("paid")' }];
  const app = render(() => <FrameInspector cells={cells} run={run} busy={false} />);
  fireEvent.change(app.getByLabelText("Saved assignments"), { target: { value: "paid" } });
  expect(app.getByText("sales.orders -> orders -> filter -> paid")).toBeTruthy();
  fireEvent.change(app.getByLabelText("DataFrame language"), { target: { value: "Scala" } });
  expect(app.queryByText(/Inferred path/)).toBeNull();
  expect(run).not.toHaveBeenCalled();
  app.unmount();
});

it("runs the inspection in the Spark group of the source and ignores other Python groups", () => {
  const run = vi.fn();
  const resolve = interpreterResolver("spark3", [
    { id: "spark3", name: "spark3", interpreters: ["spark", "pyspark"] },
    { id: "python", name: "python", interpreters: ["python"] },
  ]);
  const cells = [{ id: "a", text: "%pyspark\norders = load()" }, { id: "b", text: "%python\nother = load()" }];
  const app = render(() => <FrameInspector cells={cells} interpreter={cell => resolve(cell.text)} run={run} busy={false} />);
  expect(app.queryByRole("option", { name: "other" })).toBeNull();
  for (const name of ["orders", "typed"]) {
    fireEvent.input(app.getByLabelText("DataFrame name"), { target: { value: name } });
    fireEvent.click(app.getByText("Add and run"));
    expect(run).toHaveBeenLastCalledWith(`%spark3.pyspark\n${name}.printSchema()`);
  }
  app.unmount();
});
