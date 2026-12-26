// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { onFindRequest } from "./find";
import RenameInput from "./components/RenameInput";
import { baseExtensions, EditorState, EditorView } from "./editor/kit";
import { setState, state } from "./store";
import TemplatePanel from "./views/zeppelin/TemplatePanel";

vi.hoisted(() => { Object.defineProperty(navigator, "platform", { value: "MacIntel" }); });
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
vi.mock("./views/FileView", () => ({ default: () => <div>File</div> }));
afterEach(cleanup);

async function openTabs() {
  render(() => <App />);
  await vi.dynamicImportSettled();
  setState({ tabs: ["a", "b"].map((key) => ({ key, kind: "file" as const, title: key, filePath: key })),
    activeTab: "b", backStack: ["a"], forwardStack: [], sidebarVisible: true });
  return document.querySelector(".editor-pane.active")!;
}

it("runs a shortcut of the editor and not the shortcut of the window with the same keys", async () => {
  const view = new EditorView({ parent: await openTabs(),
    state: EditorState.create({ doc: "    x = 1", selection: { anchor: 6 }, extensions: [baseExtensions] }) });
  fireEvent.keyDown(view.contentDOM, { key: "[", keyCode: 219, metaKey: true });
  expect(view.state.doc.toString()).toBe("  x = 1");
  expect(state.activeTab).toBe("b");
});

it("leaves the Control keys of a Mac to the text field", async () => {
  await openTabs();
  fireEvent.keyDown(document.body, { key: "b", ctrlKey: true });
  expect(state.sidebarVisible).toBe(true);
  fireEvent.keyDown(document.body, { key: "b", metaKey: true });
  expect(state.sidebarVisible).toBe(false);
});

it.each([
  ["a name field", () => <RenameInput name="x" onCommit={() => {}} onCancel={() => {}} />, () => screen.getByDisplayValue("x")],
  ["the template panel", () => <TemplatePanel close={() => {}} />, () => screen.getByLabelText("Template code")],
])("closes the tab and not the window from %s", async (_place, view, field) => {
  const pane = await openTabs();
  render(view, { container: pane.appendChild(document.createElement("div")) });
  expect(fireEvent.keyDown(field(), { key: "w", metaKey: true })).toBe(false);
  expect(state.tabs.map((tab) => tab.key)).toEqual(["a"]);
});

it("runs the shortcuts of the window from a field of a notebook panel", async () => {
  const pane = await openTabs();
  render(() => <TemplatePanel close={() => {}} />, { container: pane.appendChild(document.createElement("div")) });
  fireEvent.keyDown(screen.getByLabelText("Shortcut"), { key: "b", metaKey: true });
  expect(state.sidebarVisible).toBe(false);
});

it("goes to the filter that is nearest to the focus with Command+F", async () => {
  const pane = await openTabs();
  render(() => <>
    <div><input placeholder="Filter jobs" value="etl" /></div>
    <div><input placeholder="Search log" /><button>Log line</button></div>
  </>, { container: pane.appendChild(document.createElement("div")) });
  const find = () => fireEvent.keyDown(document.activeElement!, { key: "f", metaKey: true });
  expect(find()).toBe(false);
  expect(document.activeElement).toBe(screen.getByPlaceholderText("Filter jobs"));
  expect(document.activeElement).toHaveProperty("selectionEnd", 3);
  screen.getByText("Log line").focus();
  find();
  expect(document.activeElement).toBe(screen.getByPlaceholderText("Search log"));
  setState({ activeTab: "a" });
  find();
  expect(document.activeElement).toBe(document.querySelector(".explorer input"));
});

it("lets a tab with its own search handle Command+F", async () => {
  const search = vi.fn();
  const stop = onFindRequest("b", search);
  const pane = await openTabs();
  render(() => <input placeholder="Filter rows" />, { container: pane.appendChild(document.createElement("div")) });
  fireEvent.keyDown(document.body, { key: "f", metaKey: true });
  expect(search).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.body);
  stop();
});

it("uses the search of the tab when the panel with the focus has no field", async () => {
  const search = vi.fn();
  const stop = onFindRequest("b", search);
  const pane = await openTabs();
  render(() => <section class="note-nav"><input placeholder="All cells" /></section>, { container: pane.appendChild(document.createElement("div")) });
  screen.getByPlaceholderText("All cells").focus();
  fireEvent.keyDown(document.activeElement!, { key: "f", metaKey: true });
  expect(search).toHaveBeenCalledOnce();
  stop();
});

it.each(["f", "/"])("closes the command palette before Command+%s", async (key) => {
  await openTabs();
  fireEvent.keyDown(document.body, { key: "k", metaKey: true });
  fireEvent.keyDown(document.querySelector(".palette input")!, { key, metaKey: true });
  expect(document.querySelector(".palette")).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
});

it("closes an open menu with Command+F", async () => {
  await openTabs();
  fireEvent.contextMenu(screen.getByRole("tab", { name: /^b/ }));
  screen.getByRole("menu");
  fireEvent.keyDown(document.body, { key: "f", metaKey: true });
  expect(screen.queryByRole("menu")).toBeNull();
});

it("leaves the keys that move a cell to the notebook", async () => {
  const view = new EditorView({ parent: await openTabs(),
    state: EditorState.create({ doc: "a\nb\nc", selection: { anchor: 2 }, extensions: [baseExtensions] }) });
  for (const [key, keyCode] of [["ArrowUp", 38], ["ArrowDown", 40]] as const) {
    fireEvent.keyDown(view.contentDOM, { key, keyCode, metaKey: true, altKey: true });
  }
  expect(view.state.selection.ranges).toHaveLength(1);
});

it("shows the shortcuts with Command+/", async () => {
  await openTabs();
  fireEvent.keyDown(document.body, { key: "/", metaKey: true });
  screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  fireEvent.click(screen.getByText("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("selects all text of a text field or of the text view with the cursor, but not the labels of the window", async () => {
  const pane = await openTabs();
  render(() => <>
    <p>Label</p>
    <input placeholder="Name" />
    <div class="console-text"><div>line 1</div><div>line 2</div></div>
  </>, { container: pane.appendChild(document.createElement("div")) });
  const selectAll = (target: Element) => fireEvent.keyDown(target, { key: "a", metaKey: true });
  expect(selectAll(screen.getByPlaceholderText("Name"))).toBe(true);
  expect(selectAll(document.body)).toBe(false);
  expect(getSelection()!.toString()).toBe("");
  getSelection()!.collapse(screen.getByText("line 1").firstChild, 2);
  expect(selectAll(document.body)).toBe(false);
  expect(getSelection()!.toString()).toBe("line 1line 2");
  document.querySelector(".console-text")!.append("line 3");
  selectAll(document.body);
  expect(getSelection()!.toString()).toBe("line 1line 2line 3");
  getSelection()!.removeAllRanges();
});

it("selects all text of each read-only text view", async () => {
  const pane = await openTabs();
  render(() => <>
    <pre class="result-text">result</pre>
    <details class="failure-reason" open><summary>title</summary><pre>reason</pre></details>
    <pre class="sql-plan">plan</pre>
    <pre class="text-diff"><del>old</del><ins>new</ins></pre>
  </>, { container: pane.appendChild(document.createElement("div")) });
  const selectedFrom = (text: string) => {
    getSelection()!.collapse(screen.getByText(text).firstChild, 1);
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    return getSelection()!.toString();
  };
  expect(["result", "reason", "plan", "old"].map(selectedFrom)).toEqual(["result", "reason", "plan", "oldnew"]);
  getSelection()!.removeAllRanges();
});
