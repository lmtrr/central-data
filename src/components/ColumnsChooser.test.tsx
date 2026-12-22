// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Show } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { ColumnsChooser } from "./ColumnsChooser";
import DataTable, { type Col } from "./DataTable";

const COLUMNS: Col<{ id: string }>[] = [
  { id: "id", header: "ID", accessor: (r) => r.id },
  { id: "copy", header: "Copy", accessor: (r) => r.id },
];

afterEach(cleanup);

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
