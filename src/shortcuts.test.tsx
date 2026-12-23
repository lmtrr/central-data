// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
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
