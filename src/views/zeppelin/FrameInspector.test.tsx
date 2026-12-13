// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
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
