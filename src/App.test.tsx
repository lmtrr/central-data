// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { setState, state } from "./store";

const mount = vi.hoisted(() => vi.fn());
vi.mock("./views/zeppelin/ZeppelinView", () => ({ default: () => { mount(); return <div>Open note</div>; } }));
vi.mock("./views/zeppelin/ZeppelinNotesView", () => ({ default: () => { mount(); return <div>Notes list</div>; } }));
vi.mock("./views/FileView", () => ({ default: () => { mount(); return <div>File preview</div>; } }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(() => { cleanup(); mount.mockClear(); });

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

it("closes a tab with its named close button", () => {
  setState({ connections: [], tabs: ["a", "b"].map(key => ({ key, title: key, kind: "file", filePath: key })), activeTab: "a" });
  render(() => <App />);
  fireEvent.click(screen.getAllByRole("button", { name: "Close tab" })[1]);
  expect(state.tabs.map(tab => tab.key)).toEqual(["a"]);
  expect(state.activeTab).toBe("a");
});
