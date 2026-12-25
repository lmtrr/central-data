// @vitest-environment jsdom
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import Segmented from "./Segmented";

it("tells which choice is active, also to a screen reader", () => {
  const [state, setState] = createSignal<"All" | "Failed">("All");
  render(() => <Segmented label="State" choices={["All", "Failed"]} value={state()} onPick={setState} />);
  const pressed = () => screen.getAllByRole("button", { pressed: true }).map((button) => button.textContent);
  expect(screen.getByRole("group", { name: "State" })).toBeTruthy();
  expect(pressed()).toEqual(["All"]);
  fireEvent.click(screen.getByText("Failed"));
  expect(pressed()).toEqual(["Failed"]);
});
