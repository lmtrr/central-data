// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { registerBreadcrumb } from "./breadcrumb";
import { setState, state } from "./store";
import { closeTab, moveTab } from "./tabs";

const mount = vi.hoisted(() => vi.fn());
vi.mock("./views/zeppelin/ZeppelinView", () => ({ default: () => { mount(); return <div>Open note</div>; } }));
vi.mock("./views/zeppelin/ZeppelinNotesView", () => ({ default: () => { mount(); return <div>Notes list</div>; } }));
vi.mock("./views/FileView", () => ({ default: () => { mount(); return <pre>first line{"\n"}second line</pre>; } }));
const copy = vi.hoisted(() => vi.fn());
vi.mock("./clipboard", () => ({ copyOrReport: copy }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(() => { cleanup(); mount.mockClear(); vi.restoreAllMocks(); });

it.each(["file", "connection"] as const)("defers a restored %s until the first visit", async kind => {
  const key = kind === "file" ? "file:test" : "conn:local";
  setState({ connections: [{ id: "local", name: "Local", type: "zeppelin", authType: "none" }],
    tabs: [{ key, title: "Test", kind, filePath: "test" }], activeTab: null });
  render(() => <App />);
  await vi.dynamicImportSettled();
  expect(mount).not.toHaveBeenCalled();
  setState("activeTab", key);
  await waitFor(() => expect(mount).toHaveBeenCalledOnce());
});

it("does not mount an active restored note on a disabled connection", async () => {
  const key = "note:local:one";
  setState({
    connections: [{ id: "local", name: "Local", type: "zeppelin", authType: "none", enabled: false }],
    tabs: [{ key, title: "One", kind: "note", connectionId: "local", noteId: "one" }],
    activeTab: key,
  });
  render(() => <App />);
  await vi.dynamicImportSettled();
  expect(mount).not.toHaveBeenCalled();
  setState("connections", 0, "enabled", true);
  await waitFor(() => expect(mount).toHaveBeenCalledOnce());
});

it("waits for the first visit to mount a restored note and keeps it mounted after a switch", async () => {
  const key = "note:local:one";
  setState({
    connections: [{ id: "local", name: "Local", type: "zeppelin", authType: "none" }],
    tabs: [{ key, title: "One", kind: "note", connectionId: "local", noteId: "one" }],
    activeTab: null,
  });
  const { queryByText } = render(() => <App />);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(mount).not.toHaveBeenCalled();
  setState("activeTab", key);
  await waitFor(() => expect(mount).toHaveBeenCalledOnce());
  setState("activeTab", null);
  expect(queryByText("Open note")).toBeTruthy();
});

it("tells which panel the rail shows, and does not repeat the search of the title bar", () => {
  setState({ connections: [], tabs: [], activeTab: null, sidebarVisible: true });
  render(() => <App />);
  const explorer = screen.getByRole("button", { name: "Explorer" });
  expect(explorer.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(explorer);
  expect(explorer.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getAllByRole("button", { name: /^Search/ })).toHaveLength(1);
});

it("has a landmark for each part of the window", () => {
  setState({ connections: [], tabs: [], activeTab: null, sidebarVisible: true });
  render(() => <App />);
  const landmarks: [string, string?][] = [["banner"], ["navigation", "Tool windows"], ["complementary", "Sidebar"], ["main"], ["contentinfo"]];
  for (const [role, name] of landmarks) expect(screen.getByRole(role, { name })).toBeTruthy();
});

it("closes a tab with its named close button", () => {
  setState({ connections: [], tabs: ["a", "b"].map(key => ({ key, title: key, kind: "file", filePath: key })), activeTab: "a" });
  render(() => <App />);
  fireEvent.click(screen.getAllByRole("button", { name: "Close tab" })[1]);
  expect(state.tabs.map(tab => tab.key)).toEqual(["a"]);
  expect(state.activeTab).toBe("a");
});

it("shows the address of the active connection in the header, and the service when there is no trail", () => {
  setState({
    connections: [{ id: "rm", name: "Prod", type: "yarn", url: "https://admin:secret@rm.example.com:8090/ui", authType: "none", enabled: false }],
    tabs: [{ key: "conn:rm", title: "Prod", kind: "connection" }], activeTab: "conn:rm",
  });
  registerBreadcrumb("conn:rm", []);
  const { container } = render(() => <App />);
  const parts = () => [...container.querySelectorAll(".crumb-service, .crumb-address, .crumb.muted")].map((part) => part.textContent);
  expect(parts()).toEqual(["Hadoop YARN", "rm.example.com:8090"]);
  registerBreadcrumb("conn:rm", [{ label: "app-1" }]);
  expect(parts()).toEqual(["rm.example.com:8090", "›app-1"]);
});

it("does not repeat the bucket when the trail starts with it", () => {
  setState({
    connections: [{ id: "s3", name: "Lake", type: "s3", s3: { bucket: "sales" }, enabled: false } as never],
    tabs: [{ key: "conn:s3", title: "Lake", kind: "connection" }], activeTab: "conn:s3",
  });
  registerBreadcrumb("conn:s3", [{ label: "sales" }]);
  const { container } = render(() => <App />);
  expect(container.querySelector(".breadcrumb")!.textContent).toMatch(/Lake›sales$/);
});

it("scrolls the active tab into view when it changes and when the sidebar changes", () => {
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function () { scrolled.push(this.textContent ?? ""); };
  try {
    setState({ connections: [], tabs: ["a", "b"].map(key => ({ key, title: key, kind: "file", filePath: key })), activeTab: "a", sidebarVisible: false });
    render(() => <App />);
    scrolled.length = 0;
    setState("activeTab", "b");
    expect(scrolled).toEqual(["b"]);
    setState("sidebarVisible", true);
    expect(scrolled).toEqual(["b", "b"]);
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("shows the content header only when a tab is open", () => {
  setState({ connections: [], tabs: [{ key: "a", title: "a", kind: "file", filePath: "a" }], activeTab: "a" });
  const { container } = render(() => <App />);
  expect(container.querySelector(".content-header")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close tab" }));
  expect(container.querySelector(".content-header")).toBeNull();
});

const TAB_WIDTHS: Record<string, number> = { a: 60, b: 200, c: 100 };
const tabOrder = () => state.tabs.map((tab) => tab.key).join("");
const pill = (key: string) => screen.getByRole("tab", { name: new RegExp(`^${key}`) });

function renderTabs() {
  setState({ connections: [], tabs: ["a", "b", "c"].map(key => ({ key, title: key, kind: "file", filePath: `/data/${key}` })),
    activeTab: "b", backStack: [], forwardStack: [] });
  const { container } = render(() => <App />);
  // jsdom has no layout, so each tab starts at the end of the tab before it.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const widths = [...container.querySelectorAll(".tab-pill")].map(tab => ({ tab, width: TAB_WIDTHS[tab.textContent!.trim()] }));
    const index = widths.findIndex(({ tab }) => tab === this);
    if (index < 0) return new DOMRect();
    const left = widths.slice(0, index).reduce((sum, { width }) => sum + width, 0);
    return new DOMRect(left, 0, widths[index].width, 30);
  });
  return container;
}

function release(element: HTMLElement) {
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

const moveTo = (clientX: number, buttons = 1) => fireEvent.mouseMove(window, { clientX, buttons });

it("moves a dragged tab when the pointer passes the middle of a neighbor, and does not swap back at once", () => {
  renderTabs();
  const dragged = pill("a");
  fireEvent.mouseDown(dragged, { clientX: 30 });
  moveTo(159);
  expect(tabOrder()).toBe("abc");
  expect(dragged.classList.contains("dragging")).toBe(true);
  moveTo(161);
  expect(tabOrder()).toBe("bac");
  moveTo(160);
  expect(tabOrder()).toBe("bac");
  moveTo(99);
  expect(tabOrder()).toBe("abc");
  moveTo(350);
  expect(tabOrder()).toBe("bca");
  release(dragged);
  expect(state.activeTab).toBe("b");
  expect(dragged.classList.contains("dragging")).toBe(false);
  moveTo(0);
  expect(tabOrder()).toBe("bca");
});

it("restores the order of the tabs when Escape stops a drag", () => {
  renderTabs();
  const dragged = pill("a");
  fireEvent.mouseDown(dragged, { clientX: 30 });
  moveTo(350);
  expect(tabOrder()).toBe("bca");
  fireEvent.keyDown(document.body, { key: "Escape" });
  moveTo(350);
  release(dragged);
  expect(tabOrder()).toBe("abc");
  expect(state.activeTab).toBe("b");
});

it("activates a tab after a press that moves less than the drag threshold", () => {
  renderTabs();
  fireEvent.mouseDown(pill("a"), { clientX: 30 });
  moveTo(33);
  release(pill("a"));
  expect(state.activeTab).toBe("a");
});

it.each([
  ["the close button", () => pill("a").querySelector("button")!, 0],
  ["the right button", () => pill("a"), 2],
])("does not start a drag with %s", (_name, target, button) => {
  renderTabs();
  fireEvent.mouseDown(target(), { clientX: 30, button });
  moveTo(350);
  expect(tabOrder()).toBe("abc");
});

it("prevents the native drag of the icon in a tab", () => {
  renderTabs();
  expect(fireEvent.dragStart(pill("a").firstElementChild!)).toBe(false);
});

it("stops a drag when the app unmounts", () => {
  renderTabs();
  fireEvent.mouseDown(pill("a"), { clientX: 30 });
  moveTo(161);
  cleanup();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(tabOrder()).toBe("bac");
});

it("ends the drag when the button is up, because a release above an HTML output sends no event to the page", () => {
  renderTabs();
  fireEvent.mouseDown(pill("a"), { clientX: 30 });
  moveTo(161);
  moveTo(350, 0);
  moveTo(350);
  expect(tabOrder()).toBe("bac");
  expect(pill("a").classList.contains("dragging")).toBe(false);
});

it("activates a tab after a small drag that does not change the order", () => {
  renderTabs();
  fireEvent.mouseDown(pill("a"), { clientX: 30 });
  moveTo(38);
  release(pill("a"));
  expect(state.activeTab).toBe("a");
});

it("does not start a drag with Control, because it opens the menu", () => {
  renderTabs();
  fireEvent.mouseDown(pill("a"), { clientX: 30, ctrlKey: true });
  moveTo(350);
  expect(tabOrder()).toBe("abc");
});

it("moves the focused tab with Alt+Shift and an arrow key, and keeps its focus", () => {
  renderTabs();
  const tab = pill("b");
  tab.focus();
  fireEvent.keyDown(tab, { key: "ArrowRight", altKey: true, shiftKey: true });
  expect(tabOrder()).toBe("acb");
  expect(document.activeElement).toBe(tab);
  fireEvent.keyDown(tab, { key: "ArrowRight", altKey: true, shiftKey: true });
  expect(tabOrder()).toBe("acb");
  fireEvent.keyDown(tab, { key: "ArrowLeft", altKey: true, shiftKey: true });
  expect(tabOrder()).toBe("abc");
  expect(document.activeElement).toBe(tab);
});

it("moves a tab from its menu, but not past the ends", () => {
  renderTabs();
  fireEvent.contextMenu(pill("a"));
  expect(screen.getByRole("menuitem", { name: "Move Left" }).matches(":disabled, [aria-disabled=true]")).toBe(true);
  fireEvent.click(screen.getByRole("menuitem", { name: "Move Right" }));
  expect(tabOrder()).toBe("bac");
});

it.each([
  ["Close All", "a", "", null],
  ["Close Others", "a", "a", "a"],
  ["Close Others", "c", "c", "c"],
  ["Close Tabs to the Right", "a", "a", "a"],
])("closes tabs with %s on %s, and does not load a tab that the user did not visit and that closes", async (label, on, left, active) => {
  renderTabs();
  await waitFor(() => expect(mount).toHaveBeenCalledOnce());
  fireEvent.contextMenu(pill(on));
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
  await vi.dynamicImportSettled();
  expect(tabOrder()).toBe(left);
  expect(state.activeTab).toBe(active);
  expect(mount).toHaveBeenCalledTimes(left === "" ? 1 : 2);
});

it("keeps the focus and the visibility of a tab that moves from its menu", () => {
  renderTabs();
  const tab = pill("a");
  const show = vi.fn();
  tab.scrollIntoView = show;
  tab.focus();
  fireEvent.contextMenu(tab);
  fireEvent.click(screen.getByRole("menuitem", { name: "Move Right" }));
  expect(document.activeElement).toBe(tab);
  expect(show).toHaveBeenCalled();
});

it("does not move or replace the panes in the DOM when a tab moves", () => {
  const container = renderTabs();
  const area = container.querySelector(".editor-area")!;
  const panes = [...area.children];
  const changes = new MutationObserver(() => {});
  changes.observe(area, { childList: true });
  moveTab("a", 2);
  expect([...area.children]).toEqual(panes);
  expect(changes.takeRecords()).toEqual([]);
  closeTab("b");
  expect([...area.children]).toEqual([panes[0], panes[2]]);
});

it("shows the full title of a tab, with the connection of a note or the path of a file", () => {
  setState({
    connections: [{ id: "local", name: "Local", type: "zeppelin", authType: "none" }],
    tabs: [
      { key: "note:local:one", title: "One", kind: "note", connectionId: "local", noteId: "one" },
      { key: "file:a", title: "a.csv", kind: "file", filePath: "/data/a.csv" },
      { key: "conn:local", title: "Local", kind: "connection" },
    ],
    activeTab: null,
  });
  render(() => <App />);
  expect(screen.getAllByRole("tab").map(tab => tab.title)).toEqual(["One\nLocal", "a.csv\n/data/a.csv", "Local"]);
});

it("copies a complete text block, for example a stack trace, from the general menu", async () => {
  setState({ connections: [], tabs: [{ key: "file:a", title: "a", kind: "file", filePath: "/a" }], activeTab: "file:a" });
  render(() => <App />);
  fireEvent.contextMenu(await screen.findByText(/second line/));
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy Shown Text" }));
  expect(copy).toHaveBeenCalledWith("first line\nsecond line");
  fireEvent.contextMenu(document.body);
  expect(screen.queryByRole("menuitem", { name: "Copy Shown Text" })).toBeNull();
});
