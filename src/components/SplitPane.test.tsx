// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import { setState, setting } from "../store";
import SplitPane from "./SplitPane";

afterEach(() => { cleanup(); setState("settings", {}); });

const mount = () =>
  render(() => <SplitPane direction="horizontal" persistKey="t" defaultRatio={0.4} first="a" second="b" />);
const value = () => screen.getByRole("separator").getAttribute("aria-valuenow");

it("moves the splitter with the arrow keys and keeps the new size", () => {
  mount();
  const splitter = screen.getByRole("separator");
  fireEvent.keyDown(splitter, { key: "ArrowRight" });
  fireEvent.keyDown(splitter, { key: "ArrowUp" });
  expect(value()).toBe("45");
  expect(setting("split:t", 0)).toBeCloseTo(0.45);
  for (let i = 0; i < 20; i++) fireEvent.keyDown(splitter, { key: "ArrowRight" });
  expect(value()).toBe("90");
});

it("goes back to the default size with a double-click", () => {
  mount();
  fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
  fireEvent.dblClick(screen.getByRole("separator"));
  expect(value()).toBe("40");
  expect(setting("split:t", 0)).toBe(0.4);
});
