// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import NotebookNavigator, { registerSymbols } from "./NotebookNavigator";

it("refreshes declarations in a changed cell without reopening the search panel", () => {
  const [revision, setRevision] = createSignal(0);
  const cells = [{ id: "a", text: "old = 1" }, { id: "b", text: "keep = 2" }];
  const nav = render(() => <NotebookNavigator mode="Symbols" handles={new Map()} recent={[]} revision={revision()}
    paragraphs={cells} close={vi.fn()} navigate={vi.fn()} />);
  expect(nav.getByText("old")).toBeTruthy();
  cells[0].text = "updated = 1";
  setRevision(1);
  expect(nav.queryByText("old")).toBeNull();
  expect(nav.getByText("updated")).toBeTruthy();
  expect(nav.getByText("keep")).toBeTruthy();
  nav.unmount();
});

it("finds the declared view instead of the IF keyword", () => {
  const nav = render(() => <NotebookNavigator mode="Symbols" handles={new Map()} recent={[]} revision={0}
    paragraphs={[{ id: "a", text: "%spark.sql\nCREATE GLOBAL TEMP VIEW IF NOT EXISTS sales AS SELECT 1" }]}
    close={vi.fn()} navigate={vi.fn()} />);
  expect(nav.queryByText("sales")).toBeTruthy();
  nav.unmount();
});

it("opens a declaration in the right note and removes closed notes from search", () => {
  const jump = vi.fn();
  const source = { paragraphs: [{ id: "a", text: "def calculate():" }], handles: new Map(), revision: 0 };
  const note = render(() => {
    registerSymbols({ ...source, title: "Sales", jump });
    return null;
  });
  const nav = render(() => <NotebookNavigator {...source} recent={[]} mode="Open notes" close={vi.fn()} navigate={vi.fn()} />);
  fireEvent.click(nav.getByText("calculate in Sales"));
  expect(jump).toHaveBeenCalledWith(expect.objectContaining({ id: "a", from: 4, to: 13 }));
  note.unmount();
  expect(nav.queryByText("calculate in Sales")).toBeNull();
  nav.unmount();
});
