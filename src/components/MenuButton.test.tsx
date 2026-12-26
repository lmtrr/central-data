// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import MenuButton from "./MenuButton";

afterEach(cleanup);

function clickWithMouse(button: HTMLElement) {
  fireEvent.mouseDown(button);
  fireEvent.click(button);
}

it("closes its menu with a second click", () => {
  render(() => <MenuButton items={[{ label: "One" }]}>Open</MenuButton>);
  const button = screen.getByRole("button");
  const isOpen = () => button.getAttribute("aria-expanded") === "true" && !!screen.queryByRole("menu");
  const states = [1, 2, 3].map(() => { clickWithMouse(button); return isOpen(); });
  expect(states).toEqual([true, false, true]);
});

it("runs the only item without a menu when it is direct", () => {
  const onClick = vi.fn();
  render(() => <MenuButton direct items={[{ label: "One", onClick }]}>Open</MenuButton>);
  clickWithMouse(screen.getByRole("button"));
  expect(onClick).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
});
