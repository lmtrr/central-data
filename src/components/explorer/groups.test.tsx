// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { resolveDialog } from "../../dialogs";
import { setSetting, setState, state } from "../../store";
import DialogHost from "../DialogHost";
import type { MenuItem } from "../PopupMenu";
import ToolWindow from "../ToolWindow";

const invoke = vi.hoisted(() => vi.fn());
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../../sidecar", () => ({ callSidecar: async () => [] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../contextmenu", () => ({
  openContextMenu: (event: Event, items: MenuItem[]) => { event.stopPropagation(); menus.items = items; },
}));

const kafka = (id: string, more: Partial<Connection> = {}): Connection =>
  ({ id, name: id, type: "kafka", authType: "none", enabled: true, ...more });

/** team > inner, and one connection in each place. */
function showTree() {
  setState({
    groups: [{ id: "team", name: "team" }, { id: "inner", name: "inner", parentId: "team" }],
    connections: [kafka("top"), kafka("mid", { groupId: "team" }), kafka("low", { groupId: "inner" })],
    tabs: [], activeTab: null,
  });
  render(() => <><ToolWindow /><DialogHost /></>);
}

beforeEach(() => {
  setSetting("treeExpanded", {});
  invoke.mockReset().mockResolvedValue(null);
});
afterEach(() => { cleanup(); resolveDialog(null); vi.useRealTimers(); });

const row = (name: string) => screen.getByText(name, { selector: ".name" }).closest<HTMLElement>(".tree-item")!;
const rows = () => [...document.querySelectorAll<HTMLElement>(".tree-item")]
  .map((el) => `${" ".repeat(Number(el.dataset.depth))}${el.querySelector(".name, input")!.textContent || "?"}`);
const groupIdOf = (id: string) => state.connections.find((conn) => conn.id === id)!.groupId;
const parentIdOf = (id: string) => state.groups.find((group) => group.id === id)!.parentId;

function menuItem(name: string, ...path: string[]): MenuItem {
  fireEvent.contextMenu(row(name));
  let items = menus.items;
  let found: MenuItem | undefined;
  for (const label of path) {
    found = items.find((item) => item.label === label);
    if (!found) throw new Error(`No menu item ${label}`);
    items = found.submenu ?? [];
  }
  return found!;
}

function moveOver(place: Element | null) {
  document.elementFromPoint = () => place;
  fireEvent.mouseMove(window, { clientX: 50, clientY: 50, buttons: 1 });
}
function drag(name: string, over: Element | null) {
  fireEvent.mouseDown(row(name), { button: 0, clientX: 0, clientY: 0 });
  moveOver(over);
}
function dragAndDrop(name: string, over: Element | null) {
  drag(name, over);
  fireEvent.mouseUp(window);
}

it("moves a connection to the group, or to the group of the row, where the user drops it", () => {
  showTree();
  dragAndDrop("top", row("inner"));
  expect(groupIdOf("top")).toBe("inner");
  dragAndDrop("top", row("mid"));
  expect(groupIdOf("top")).toBe("team");
  dragAndDrop("top", screen.getByRole("tree"));
  expect(groupIdOf("top")).toBeUndefined();
  dragAndDrop("mid", document.body);
  expect(groupIdOf("mid")).toBe("team");
});

it("does not move a group into itself or into a group below it", () => {
  showTree();
  dragAndDrop("team", row("low"));
  dragAndDrop("team", row("team"));
  expect(parentIdOf("team")).toBeUndefined();
  dragAndDrop("inner", row("top"));
  expect(parentIdOf("inner")).toBeUndefined();
  dragAndDrop("team", row("inner"));
  expect(parentIdOf("team")).toBe("inner");
});

it("ends a drag when the tree goes away", () => {
  showTree();
  drag("top", row("team"));
  cleanup();
  fireEvent.mouseUp(window);
  expect(groupIdOf("top")).toBeUndefined();
});

it("opens a closed group when the pointer stays on it during a drag, but not when it only goes across it", () => {
  vi.useFakeTimers();
  showTree();
  fireEvent.click(row("team"));
  expect(rows()).toEqual(["team", "top"]);
  const team = row("team");
  drag("top", team);
  vi.advanceTimersByTime(300);
  moveOver(document.body);
  vi.advanceTimersByTime(2000);
  expect(rows()).toEqual(["team", "top"]);
  moveOver(team);
  vi.advanceTimersByTime(1000);
  expect(rows()).toEqual(["team", " inner", "  low", " mid", "top"]);
});

it("moves the content of a removed group one level up", async () => {
  showTree();
  menuItem("inner", "Remove Group…").onClick!();
  fireEvent.click(await screen.findByText("Remove Group"));
  await waitFor(() => expect(state.groups.map((group) => group.id)).toEqual(["team"]));
  expect(groupIdOf("low")).toBe("team");
  menuItem("team", "Remove Group…").onClick!();
  fireEvent.click(await screen.findByText("Remove Group"));
  await waitFor(() => expect(state.groups).toEqual([]));
  expect(rows()).toEqual(["top", "mid", "low"]);
});

it("offers each group with its full path as a target, but not the group itself or a group below it", () => {
  showTree();
  const targets = (name: string) => menuItem(name, "Move to").submenu!.map((item) => `${item.label}${item.checked ? "*" : ""}`);
  expect(targets("low")).toEqual(["Top Level", "team", "team / inner*", "", "New Group"]);
  expect(targets("inner")).toEqual(["Top Level", "team*"]);
  expect(targets("team")).toEqual(["Top Level*"]);
  menuItem("low", "Move to", "team").onClick!();
  expect(groupIdOf("low")).toBe("team");
});

it("puts a connection in a new group at the same place, ready for a name", () => {
  showTree();
  menuItem("mid", "Move to", "New Group").onClick!();
  const created = state.groups.at(-1)!;
  expect(created).toMatchObject({ name: "New Group", parentId: "team" });
  expect(groupIdOf("mid")).toBe(created.id);
  fireEvent.input(screen.getByDisplayValue("New Group"), { target: { value: "  etl " } });
  fireEvent.keyDown(screen.getByDisplayValue(/etl/), { key: "Enter" });
  expect(state.groups.at(-1)!.name).toBe("etl");
});

it("duplicates a connection in the same group with its passwords and with a free name", () => {
  showTree();
  fireEvent.keyDown(row("mid"), { key: "d", metaKey: true });
  fireEvent.keyDown(row("mid"), { key: "d", metaKey: true });
  const [first, second] = state.connections.slice(-2);
  expect([first.name, second.name, first.groupId]).toEqual(["mid copy", "mid copy 2", "team"]);
  expect(new Set(["mid", first.id, second.id]).size).toBe(3);
  expect(invoke.mock.calls.filter(([command]) => command === "secret_copy").slice(0, 3).map(([, args]) => args)).toEqual([
    { from: "mid", to: first.id },
    { from: "mid:zeppelin", to: `${first.id}:zeppelin` },
    { from: "mid:registry", to: `${first.id}:registry` },
  ]);
});
