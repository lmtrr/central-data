// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { EditorHandle } from "../../components/CodeEditor";
import DialogHost from "../../components/DialogHost";
import { clearMessages, messages } from "../../status";
import NotebookNavigator from "./NotebookNavigator";
import { registerSymbols } from "./noteSearch";

it.each([
  ["python", "%spark.pyspark\n# total\nprint('total')\nprint(total)"],
  ["scala", '%spark\n/* total */\nprintln("total")\nprintln(total)'],
  ["sql", "%spark.sql\n-- total\nSELECT 'total', TOTAL FROM sales"],
])("finds only %s code and keeps original offsets", async (language, text) => {
  const navigate = vi.fn();
  const nav = render(() => <NotebookNavigator mode="Usages" symbol="total" handles={new Map()} recent={[]} revision={0}
    paragraphs={[{ id: "a", text }, { id: "b", text: "%md\ntotal" }]} close={vi.fn()} navigate={navigate} />);
  fireEvent.change(nav.getByLabelText("Usage language"), { target: { value: language } });
  await waitFor(() => expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(1));
  fireEvent.click(nav.container.querySelector(".note-hit")!);
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ id: "a", from: text.toLowerCase().lastIndexOf("total") }));
  nav.unmount();
});

it("uses each note's default interpreter and refreshes changed syntax", async () => {
  const [revision, update] = createSignal(0);
  const cells = [{ id: "a", text: "total = 1 # total" }];
  const note = render(() => {
    registerSymbols({ defaultInterpreter: "pyspark", title: "A", jump: vi.fn(), handles: new Map(),
      paragraphs: cells, get revision() { return revision(); } });
    return null;
  });
  const nav = render(() => <NotebookNavigator mode="Usages" symbol="total" handles={new Map()} recent={[]} revision={0}
    paragraphs={[]} close={vi.fn()} navigate={vi.fn()} />);
  fireEvent.click(nav.getByLabelText("All open notes"));
  fireEvent.change(nav.getByLabelText("Usage language"), { target: { value: "python" } });
  await nav.findByText(/in A/);
  cells[0].text = "# total";
  update(1);
  expect(nav.queryByText(/in A/)).toBeNull();
  nav.unmount();
  note.unmount();
});

it("finds complete names next to Unicode identifiers and shows the line", () => {
  const nav = render(() => <NotebookNavigator mode="Usages" symbol="id" handles={new Map()} recent={[]} revision={0}
    paragraphs={[{ id: "a", text: "éid id名 id$ _id\nprint(id)" }]} close={vi.fn()} navigate={vi.fn()} />);
  expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(1);
  expect(nav.container.querySelector(".note-hit")?.textContent).toContain("Line 2");
  nav.unmount();
});

it("searches usages across open notes on the same connection and follows the current source", () => {
  const jump = vi.fn();
  const [revision, update] = createSignal(0);
  const cells = [{ id: "a", text: "print(total)" }];
  const notes = render(() => {
    for (const connection of ["local", "other"]) registerSymbols({ connection, title: connection, jump,
      handles: new Map(), paragraphs: cells, get revision() { return revision(); } });
    return null;
  });
  const nav = render(() => <NotebookNavigator mode="Usages" symbol="total" connection="local" handles={new Map()}
    paragraphs={[]} recent={[]} revision={0} close={vi.fn()} navigate={vi.fn()} />);
  fireEvent.click(nav.getByLabelText("All open notes"));
  expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(1);
  cells[0].text = "# next\nprint(total)";
  update(1);
  fireEvent.click(nav.getByText(/in local/));
  expect(jump).toHaveBeenCalledWith(expect.objectContaining({ from: 13, to: 18 }));
  notes.unmount();
  expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(0);
  nav.unmount();
});

it("finds a long usage even when its preview is truncated", () => {
  const name = "long".repeat(30);
  const nav = render(() => <NotebookNavigator mode="Usages" symbol={name} handles={new Map()} recent={[]} revision={0}
    paragraphs={[{ id: "a", text: name }]} close={vi.fn()} navigate={vi.fn()} />);
  expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(1);
  nav.unmount();
});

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

it.each([["Match case", 2, 6], ["Whole word", 2, 0]] as const)("uses %s for search and replacement", (option, count, from) => {
  const navigate = vi.fn();
  const nav = render(() => <NotebookNavigator mode="Find" symbol="id" handles={new Map()} recent={[]} revision={0}
    paragraphs={[{ id: "a", text: "ID my_id id" }]} close={vi.fn()} navigate={navigate} />);
  fireEvent.click(nav.getByLabelText(option));
  expect(nav.container.querySelectorAll(".note-hit")).toHaveLength(count);
  fireEvent.input(nav.getByLabelText("Replacement"), { target: { value: "key" } });
  fireEvent.click(nav.getByText("Replace selected"));
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ from }), "key");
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

it("replaces each match one time when the note has more matches than the list", async () => {
  const count = 205;
  const [text, setText] = createSignal(Array(count).fill("df").join("\n"));
  const nav = render(() => <NotebookNavigator mode="Find" recent={[]} revision={text().length} close={vi.fn()}
    handles={new Map([["a", { text } as unknown as EditorHandle]])} paragraphs={[{ id: "a" }]}
    navigate={async (hit, replacement) => {
      setText(hit.text.slice(0, hit.from) + replacement + hit.text.slice(hit.to));
      return true;
    }} />);
  fireEvent.input(nav.getByLabelText("Search notebook"), { target: { value: "df" } });
  fireEvent.input(nav.getByLabelText("Replacement"), { target: { value: "df2" } });
  const button = nav.getByText<HTMLButtonElement>("Replace selected");
  for (let i = 0; i < count; i++) {
    fireEvent.click(button);
    await new Promise(resolve => setTimeout(resolve));
  }
  expect(text()).toBe(Array(count).fill("df2").join("\n"));
  expect(button.disabled).toBe(true);
}, 60000);

it("replaces all matches with the same options as the search, also the matches that the list does not show", async () => {
  const [text, setText] = createSignal("DF dfx " + Array(300).fill("df").join("\n"));
  const nav = render(() => <><NotebookNavigator mode="Find" recent={[]} revision={text().length} close={vi.fn()}
    handles={new Map([["a", { text } as unknown as EditorHandle]])} paragraphs={[{ id: "a" }]}
    navigate={async (hit, replacement) => {
      setText(hit.text.slice(0, hit.from) + replacement + hit.text.slice(hit.to));
      return true;
    }} /><DialogHost /></>);
  fireEvent.input(nav.getByLabelText("Search notebook"), { target: { value: "df" } });
  fireEvent.click(nav.getByLabelText("Match case"));
  fireEvent.click(nav.getByLabelText("Whole word"));
  fireEvent.input(nav.getByLabelText("Replacement"), { target: { value: "$&" } });
  fireEvent.click(nav.getByText("Replace all…"));
  await nav.findByText("Replace 300 matches in 1 cell?");
  fireEvent.click(nav.getByText("Replace all", { selector: ".modal button" }));
  await waitFor(() => expect(text()).toBe("DF dfx " + Array(300).fill("$&").join("\n")));
});

it("tells how many cells changed when it cannot replace all, and records one step for the Back button", async () => {
  clearMessages();
  const navigate = vi.fn(async (hit: { id: string }) => hit.id !== "c");
  const nav = render(() => <><NotebookNavigator mode="Find" recent={[]} revision={0} close={vi.fn()} handles={new Map()}
    paragraphs={["a", "b", "c", "d"].map(id => ({ id, text: "df df" }))} navigate={navigate} /><DialogHost /></>);
  fireEvent.input(nav.getByLabelText("Search notebook"), { target: { value: "df" } });
  fireEvent.click(nav.getByText("Replace all…"));
  await nav.findByText("Replace 8 matches in 4 cells?");
  fireEvent.click(nav.getByText("Replace all", { selector: ".modal button" }));
  await waitFor(() => expect(messages().map(m => m.text)).toEqual(["Replaced 4 matches in 2 of 4 cells, and then stopped at cell 3."]));
  expect(navigate.mock.calls.map(([hit, , record]: unknown[]) => [(hit as { id: string }).id, record])).toEqual([["a", true], ["b", false], ["c", false]]);
});

it("closes with Escape, but not while the user composes text", () => {
  const close = vi.fn();
  const nav = render(() => <NotebookNavigator mode="Find" handles={new Map()} recent={[]} revision={0}
    paragraphs={[]} close={close} navigate={vi.fn()} />);
  const input = nav.getByLabelText("Search notebook");
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
  nav.unmount();
});
