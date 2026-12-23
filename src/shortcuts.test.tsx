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

it("shows the shortcuts with Command+/", async () => {
  await openTabs();
  fireEvent.keyDown(document.body, { key: "/", metaKey: true });
  screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  fireEvent.click(screen.getByText("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
