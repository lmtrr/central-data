// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { setState, setting } from "../store";
import DataTable from "./DataTable";
import DetailHeader from "./DetailHeader";
import SplitPane from "./SplitPane";

afterEach(() => { cleanup(); setState({ settings: {} }); });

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

function mountDetails() {
  const [selected, setSelected] = createSignal<string | null>(null);
  render(() => (
    <SplitPane
      direction="vertical" persistKey="t" defaultRatio={0.4}
      open={selected() !== null} onClose={() => setSelected(null)}
      first={<DataTable tableKey="t" data={["a", "b"]} columns={[{ id: "n", header: "Name", accessor: (r) => `row ${r}` }]}
        rowKey={(r) => r} selectedKey={selected()} onSelect={setSelected} />}
      second={<DetailHeader name={`details of ${selected()}`} />}
    />
  ));
  const table = document.querySelector<HTMLElement>("table.data")!;
  const wrap = document.querySelector<HTMLElement>(".table-wrap")!;
  return { table, wrap, setSelected };
}

it("shows the second pane and its splitter only while a row is selected, and keeps the table", () => {
  setState("settings", { "split:t": 0.7 });
  const { table, wrap } = mountDetails();
  expect(screen.queryByRole("separator")).toBeNull();
  table.focus();
  wrap.scrollTop = 40;
  fireEvent.click(screen.getByText("row a"));
  expect(screen.getByText("details of a")).toBeTruthy();
  expect(value()).toBe("70");
  const close = screen.getByTitle("Close details");
  // The result is false when the handler stops the change of the focus.
  expect(fireEvent.mouseDown(close)).toBe(false);
  fireEvent.click(close);
  expect(screen.queryByRole("separator")).toBeNull();
  expect(document.querySelector("tr.selected")).toBeNull();
  expect(document.querySelector("table.data")).toBe(table);
  expect(document.activeElement).toBe(table);
  expect(wrap.scrollTop).toBe(40);
});

it("gives the focus to the table when the keyboard closes the pane", () => {
  const { table } = mountDetails();
  fireEvent.click(screen.getByText("row a"));
  screen.getByTitle("Close details").focus();
  fireEvent.click(screen.getByTitle("Close details"));
  expect(document.activeElement).toBe(table);
});

it("closes the pane with Escape in the table, but not in a control of the table head", () => {
  const { table } = mountDetails();
  fireEvent.click(screen.getByText("row a"));
  fireEvent.keyDown(table.querySelector("th button")!, { key: "Escape" });
  expect(screen.getByText("details of a")).toBeTruthy();
  fireEvent.keyDown(table, { key: "Escape" });
  expect(screen.queryByText("details of a")).toBeNull();
});

it("gives the focus to the table when the view closes the pane that has the focus", () => {
  const { table, setSelected } = mountDetails();
  fireEvent.click(screen.getByText("row a"));
  screen.getByTitle("Close details").focus();
  setSelected(null);
  expect(document.activeElement).toBe(table);
});

it("closes only the list of columns with the first Escape in the table", () => {
  const { table } = mountDetails();
  fireEvent.click(screen.getByText("row a"));
  fireEvent.click(screen.getByTitle("Columns"));
  fireEvent.keyDown(table, { key: "Escape" });
  expect(document.querySelector(".chooser-popup")).toBeNull();
  expect(screen.getByText("details of a")).toBeTruthy();
  fireEvent.keyDown(table, { key: "Escape" });
  expect(screen.queryByText("details of a")).toBeNull();
});
