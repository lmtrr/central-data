// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setState, state } from "../store";
import { openTab } from "../tabs";
import TitleBar from "./TitleBar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const titles = () => state.tabs.map((tab) => tab.title);

beforeEach(() => {
  setState({ tabs: [], activeTab: null });
  for (const name of ["one", "two", "three"]) openTab({ key: name, kind: "file", title: name, filePath: `/${name}.csv` });
  render(() => <TitleBar fullscreen={false} />);
});
afterEach(cleanup);

it("moves the focus between the tabs with the arrow keys, and Enter opens the tab", () => {
  const [one, , three] = screen.getAllByRole("tab");
  three.focus();
  fireEvent.keyDown(three, { key: "ArrowRight" });
  expect(document.activeElement).toBe(one);
  expect(state.activeTab).toBe("three");
  fireEvent.keyDown(one, { key: "Enter" });
  expect(state.activeTab).toBe("one");
  fireEvent.keyDown(one, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(three);
});

it("moves a tab with Option+Shift and an arrow key, and the tab keeps the focus", () => {
  const one = screen.getAllByRole("tab")[0];
  one.focus();
  fireEvent.keyDown(one, { key: "ArrowRight", altKey: true, shiftKey: true });
  expect(titles()).toEqual(["two", "one", "three"]);
  expect(document.activeElement).toBe(one);
  fireEvent.keyDown(one, { key: "ArrowLeft", altKey: true, shiftKey: true });
  fireEvent.keyDown(one, { key: "ArrowLeft", altKey: true, shiftKey: true });
  expect(titles()).toEqual(["one", "two", "three"]);
});

it("closes a tab with the middle mouse button", () => {
  fireEvent.mouseDown(screen.getAllByRole("tab")[1], { button: 1 });
  expect(titles()).toEqual(["one", "three"]);
  expect(state.activeTab).toBe("three");
});
