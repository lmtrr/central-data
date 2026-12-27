// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Show } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { ColumnsChooser } from "./ColumnsChooser";
import DataTable, { type Col } from "./DataTable";

const COLUMNS: Col<{ id: string }>[] = [
  { id: "id", header: "ID", accessor: (r) => r.id },
  { id: "copy", header: "Copy", accessor: (r) => r.id },
];

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const renderTable = (hideChooser: boolean) => render(() => <>
  <DataTable tableKey="t" data={[{ id: "a" }]} columns={COLUMNS} rowKey={(r) => r.id} hideChooser={hideChooser} />
  <Show when={hideChooser}><ColumnsChooser tableKey="t" /></Show>
</>);
const open = () => fireEvent.click(screen.getByTitle("Columns"));
const choices = () => screen.queryAllByRole("checkbox");

it.each([["header", false], ["toolbar", true]])("closes the %s chooser on an outside click or Escape", (_, hideChooser) => {
  renderTable(hideChooser);
  open();
  fireEvent.mouseDown(choices()[0]);
  expect(choices()).toHaveLength(2);
  fireEvent.mouseDown(document.body);
  expect(choices()).toHaveLength(0);
  open();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(choices()).toHaveLength(0);
});

it("closes on a second click of the button", () => {
  renderTable(false);
  open();
  fireEvent.mouseDown(screen.getByTitle("Columns"));
  open();
  expect(choices()).toHaveLength(0);
});

it("hides a column from its checkbox", () => {
  renderTable(false);
  open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Copy" }));
  expect(screen.queryByRole("columnheader", { name: "Copy" })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Copy" }).checked).toBe(false);
});

it("keeps the whole list in the window when the table is at the bottom", () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(180);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(window.innerWidth - 24, window.innerHeight - 100, 20, 20));
  renderTable(false);
  open();
  const { position, left, top } = document.querySelector<HTMLElement>(".chooser-popup")!.style;
  expect({ position, left, top }).toEqual({
    position: "fixed", left: `${window.innerWidth - 184}px`, top: `${window.innerHeight - 304}px`,
  });
});

it("gives the focus back to its button after Escape", () => {
  renderTable(false);
  const button = screen.getByTitle("Columns");
  button.focus();
  open();
  choices()[0].focus();
  fireEvent.keyDown(choices()[0], { key: "Escape" });
  expect(document.activeElement).toBe(button);
});
