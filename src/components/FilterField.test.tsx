// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import FilterField from "./FilterField";

afterEach(cleanup);

it("clears the filter with Escape, but not while the user composes text", () => {
  const change = vi.fn();
  const field = render(() => <FilterField label="Filter" value="é" onChange={change} onArrowDown={vi.fn()} />);
  const input = field.getByLabelText("Filter");
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(change).toHaveBeenCalledWith("");
});
