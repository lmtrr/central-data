// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import FilterInput from "./FilterInput";

afterEach(cleanup);

it("clears the text with the first Escape, and gives the next Escape to the parent", () => {
  const parent = vi.fn();
  const [value, setValue] = createSignal("");
  render(() => <div onKeyDown={parent}><FilterInput placeholder="Filter" value={value()} onChange={setValue} /></div>);
  const input = screen.getByLabelText<HTMLInputElement>("Filter");
  fireEvent.input(input, { target: { value: "abc" } });
  expect(value()).toBe("abc");
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
  expect(input.value).toBe("");
  expect(parent).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(parent).toHaveBeenCalledOnce();
});
