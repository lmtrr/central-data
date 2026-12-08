// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@solidjs/testing-library";
import { Show } from "solid-js";
import { setState, state } from "./store";
import { onRefreshRequest } from "./refresh";
import { fallbackMenu, setFallbackMenu } from "./contextmenu";
import PopupMenu from "./components/PopupMenu";

function MenuHost() {
  return (
    <Show when={fallbackMenu()}>
      {(m) => <PopupMenu x={m().x} y={m().y} items={m().items} onClose={() => setFallbackMenu(null)} />}
    </Show>
  );
}

const T1 = { key: "conn:a", kind: "connection", title: "A", connectionType: "spark-history" };
const T2 = { key: "conn:b", kind: "connection", title: "B", connectionType: "spark-history" };
const T3 = { key: "settings", kind: "settings", title: "Settings" };

beforeEach(() => {
  cleanup();
  setFallbackMenu(null);
  setState({ connections: [], tabs: [], activeTab: null, sidebarVisible: true });
});

describe("context menus", () => {
  it("tab pill 'Close Others' leaves only that tab", async () => {
    setState({ tabs: [T1, T2, T3] as never, activeTab: "conn:a" });
    const App = (await import("./App")).default;
    const { container } = render(() => <App />);
    const pill = Array.from(container.querySelectorAll(".tab-pill"))
      .find((p) => p.textContent?.includes("B"))!;
    fireEvent.contextMenu(pill);
    fireEvent.click(await screen.findByText("Close Others"));
    expect(state.tabs.map((t) => t.key)).toEqual(["conn:b"]);
  });

  it("'Close Tabs to the Right' is disabled on the last tab", async () => {
    setState({ tabs: [T1, T2] as never, activeTab: "conn:a" });
    const App = (await import("./App")).default;
    const { container } = render(() => <App />);
    const pill = Array.from(container.querySelectorAll(".tab-pill"))
      .find((p) => p.textContent?.includes("B"))!;
    fireEvent.contextMenu(pill);
    const item = (await screen.findByText("Close Tabs to the Right")).closest(".item")!;
    expect(item.classList.contains("disabled")).toBe(true);
  });

  it("right-click on an input keeps the default menu", async () => {
    const App = (await import("./App")).default;
    const { container } = render(() => <App />);
    const input = container.querySelector(".explorer-filter input")!;
    const prevented = !fireEvent.contextMenu(input);
    expect(prevented).toBe(false);
    await waitFor(() => expect(container.querySelector(".popup")).toBeNull());
  });

  it("right-click in content offers Refresh that fires the tab callback", async () => {
    setState({ tabs: [T1] as never, activeTab: "conn:a" });
    const cb = vi.fn();
    const off = onRefreshRequest("conn:a", cb);
    const App = (await import("./App")).default;
    const { container } = render(() => <App />);
    fireEvent.contextMenu(container.querySelector(".main")!);
    fireEvent.click(await screen.findByText("Refresh"));
    expect(cb).toHaveBeenCalledOnce();
    off();
  });

  it("DataTable row right-click selects the row and copies TSV", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    const DataTable = (await import("./components/DataTable")).default;
    const selected: unknown[] = [];
    const { container } = render(() => (
      <>
        <DataTable
          tableKey="t"
          data={[{ id: "1", name: "alpha" }, { id: "2", name: "beta" }]}
          columns={[
            { id: "id", header: "ID", accessor: (r: { id: string; name: string }) => r.id },
            { id: "name", header: "Name", accessor: (r: { id: string; name: string }) => r.name },
          ]}
          rowKey={(r) => r.id}
          onSelect={(r) => selected.push(r)}
        />
        <MenuHost />
      </>
    ));
    const row = container.querySelectorAll("tr.row")[1];
    const cell = row.querySelectorAll("td")[1];
    fireEvent.contextMenu(cell);
    expect(selected).toEqual([{ id: "2", name: "beta" }]);
    fireEvent.click(await screen.findByText("Copy Row"));
    await waitFor(() => expect(write).toHaveBeenCalledWith("2\tbeta"));
  });
});

describe("PopupMenu", () => {
  it("renders separators and closes on Escape", async () => {
    const PopupMenu = (await import("./components/PopupMenu")).default;
    const onClose = vi.fn();
    const { container } = render(() => (
      <PopupMenu x={10} y={10} onClose={onClose}
        items={[{ label: "One" }, { label: "", separator: true }, { label: "Two" }]} />
    ));
    expect(container.querySelectorAll(".sep").length).toBe(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("clamps the position inside the viewport", async () => {
    const PopupMenu = (await import("./components/PopupMenu")).default;
    const { container } = render(() => (
      <PopupMenu x={window.innerWidth + 500} y={10} onClose={() => {}}
        items={[{ label: "One" }]} />
    ));
    const el = container.querySelector<HTMLElement>(".popup")!;
    expect(parseInt(el.style.left)).toBeLessThan(window.innerWidth);
  });
});
