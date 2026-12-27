// @vitest-environment jsdom
import { afterEach, describe, expect, it, beforeEach, vi } from "vitest";
import { createSignal, Show } from "solid-js";
import { render, fireEvent, cleanup, screen } from "@solidjs/testing-library";
import PopupMenu, { type MenuItem } from "./PopupMenu";

beforeEach(() => { cleanup(); });

function mount() {
  const onClose = vi.fn();
  const moved: string[] = [];
  const items: MenuItem[] = [
    { label: "Open" },
    { label: "Move to", submenu: [
      { label: "Production", onClick: () => moved.push("Production") },
      { label: "Staging", onClick: () => moved.push("Staging") },
    ] },
  ];
  const { container } = render(() => <PopupMenu items={items} x={10} y={10} onClose={onClose} />);
  const menus = () => Array.from(container.querySelectorAll(".popup"));
  const rows = (menu: Element) => Array.from(menu.querySelectorAll(".item")).map((r) => r.textContent);
  return { container, onClose, moved, menus, rows };
}
const key = (k: string) => fireEvent.keyDown(window, { key: k });

describe("submenus", () => {
  it("an item with a submenu opens it on hover, and a click on a child runs it and closes the menus", () => {
    const { container, onClose, moved, menus, rows } = mount();
    const parent = container.querySelectorAll(".popup .item")[1];
    expect(parent.querySelector(".mi-arrow")).toBeTruthy();
    expect(menus().length).toBe(1);
    fireEvent.mouseEnter(parent);
    expect(menus().length).toBe(2);
    expect(rows(menus()[1])).toEqual(["Production", "Staging"]);
    fireEvent.click(menus()[1].querySelectorAll(".item")[1]);
    expect(moved).toEqual(["Staging"]);
    expect(onClose).toHaveBeenCalled();
  });

  it("the pointer on a different item closes the submenu", () => {
    const { container, menus } = mount();
    fireEvent.mouseEnter(container.querySelectorAll(".popup .item")[1]);
    fireEvent.mouseEnter(container.querySelectorAll(".popup .item")[0]);
    expect(menus().length).toBe(1);
  });

  it("the arrow keys open the submenu, go back to the parent, and Enter runs the child", () => {
    const { onClose, moved, menus } = mount();
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowRight");
    expect(menus().length).toBe(2);
    key("ArrowLeft");
    expect(menus().length).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    key("ArrowRight");
    key("Enter");
    expect(moved).toEqual(["Production"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the pointer moves to an open submenu", () => {
  const SUBMENU_WAIT_MS = 300;
  const PARENT_LEFT = 200;
  const POINTER_X = 250;

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  function openFirstGroup(submenuLeft = 300) {
    const items: MenuItem[] = [
      { label: "spark", submenu: [{ label: "spark.sql" }] },
      { label: "flink", submenu: [{ label: "flink.ssql" }] },
      { label: "hive" },
      { label: "off", disabled: true },
    ];
    const { container, unmount } = render(() => <PopupMenu items={items} x={PARENT_LEFT} y={10} onClose={() => {}} />);
    const parent = container.querySelector<HTMLElement>(".popup")!;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return new DOMRect(parent.contains(this) ? PARENT_LEFT : submenuLeft, 0, 100, 100);
    });
    const row = (index: number) => parent.querySelectorAll(".item")[index];
    // A browser sends mouseenter before the mousemove at the same position.
    const enter = (index: number, clientX: number) => {
      fireEvent.mouseEnter(row(index), { clientX });
      fireEvent.mouseMove(row(index), { clientX });
    };
    const child = () => container.querySelectorAll(".popup")[1]?.textContent;
    const highlighted = () => Array.from(parent.querySelectorAll(".item.hl")).map((r) => r.textContent);
    enter(0, POINTER_X);
    expect(child()).toBe("spark.sql");
    return { parent, row, enter, child, highlighted, unmount };
  }

  it.each([
    ["right", 300, POINTER_X + 5],
    ["left", 100, POINTER_X - 5],
  ])("waits before a different row replaces a submenu on the %s", (_side, submenuLeft, clientX) => {
    const { enter, child, highlighted } = openFirstGroup(submenuLeft);
    enter(1, clientX);
    vi.advanceTimersByTime(SUBMENU_WAIT_MS - 1);
    expect(child()).toBe("spark.sql");
    expect(highlighted()).toEqual(["spark"]);
    vi.advanceTimersByTime(1);
    expect(child()).toBe("flink.ssql");
    expect(highlighted()).toEqual(["flink"]);
  });

  it.each([
    ["vertically", 300, POINTER_X],
    ["away from a submenu on the right", 300, POINTER_X - 5],
    ["away from a submenu on the left", 100, POINTER_X + 5],
  ])("changes the submenu at once when the pointer moves %s", (_direction, submenuLeft, clientX) => {
    const { enter, child } = openFirstGroup(submenuLeft);
    enter(1, clientX);
    expect(child()).toBe("flink.ssql");
  });

  it.each([
    ["right", 300, 1],
    ["left", 100, -1],
  ])("keeps a submenu on the %s when the pointer moves to it slowly in whole pixels", (_side, submenuLeft, step) => {
    const { row, enter, child } = openFirstGroup(submenuLeft);
    vi.advanceTimersByTime(1000);
    fireEvent.mouseMove(row(0), { clientX: POINTER_X + step });
    vi.advanceTimersByTime(16);
    enter(1, POINTER_X + step);
    expect(child()).toBe("spark.sql");
  });

  it("changes the submenu at once when the pointer stops and then moves vertically", () => {
    const { row, enter, child } = openFirstGroup();
    fireEvent.mouseMove(row(0), { clientX: POINTER_X + 20 });
    vi.advanceTimersByTime(1000);
    enter(1, POINTER_X + 20);
    expect(child()).toBe("flink.ssql");
  });

  it("waits only for the last row that the pointer enters", () => {
    const { enter, child } = openFirstGroup();
    enter(1, POINTER_X + 5);
    vi.advanceTimersByTime(SUBMENU_WAIT_MS - 1);
    enter(2, POINTER_X + 10);
    vi.advanceTimersByTime(SUBMENU_WAIT_MS - 1);
    expect(child()).toBe("spark.sql");
    vi.advanceTimersByTime(1);
    expect(child()).toBeUndefined();
  });

  it.each<[string, (menu: ReturnType<typeof openFirstGroup>) => void]>([
    ["leaves the parent menu", ({ parent }) => fireEvent.mouseLeave(parent)],
    ["comes back to the row of the submenu", ({ enter }) => enter(0, POINTER_X + 10)],
    ["enters a disabled row", ({ enter }) => enter(3, POINTER_X + 10)],
  ])("keeps the submenu when the pointer %s", (_action, act) => {
    const menu = openFirstGroup();
    menu.enter(1, POINTER_X + 5);
    act(menu);
    vi.advanceTimersByTime(SUBMENU_WAIT_MS);
    expect(menu.child()).toBe("spark.sql");
    expect(menu.highlighted()).toEqual(["spark"]);
  });

  it("opens the submenu of a clicked row at once and only one time", () => {
    const { row, enter, child, highlighted, parent } = openFirstGroup();
    enter(1, POINTER_X + 5);
    fireEvent.click(row(1));
    expect(child()).toBe("flink.ssql");
    expect(highlighted()).toEqual(["flink"]);
    const opened = parent.nextElementSibling;
    vi.advanceTimersByTime(SUBMENU_WAIT_MS);
    expect(parent.nextElementSibling).toBe(opened);
  });

  it("a key cancels the wait", () => {
    const { enter, child } = openFirstGroup();
    enter(1, POINTER_X + 5);
    key("ArrowDown");
    vi.advanceTimersByTime(SUBMENU_WAIT_MS);
    expect(child()).toBe("spark.sql");
  });

  it("stops the wait when the menu closes", () => {
    const { enter, unmount } = openFirstGroup();
    enter(1, POINTER_X + 5);
    unmount();
    const measure = vi.mocked(Element.prototype.getBoundingClientRect);
    measure.mockClear();
    vi.advanceTimersByTime(SUBMENU_WAIT_MS);
    expect(measure).not.toHaveBeenCalled();
  });
});

it("tells a screen reader the highlighted item, and returns the focus when it closes", () => {
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  const [open, setOpen] = createSignal(true);
  render(() => (
    <Show when={open()}>
      <PopupMenu x={0} y={0} onClose={() => setOpen(false)}
        items={[{ label: "Wrap", checked: true, onClick: () => {} }, { label: "Delete", disabled: true }]} />
    </Show>
  ));
  const menu = screen.getByRole("menu");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  const wrap = screen.getByRole("menuitemcheckbox", { checked: true });
  expect(menu.getAttribute("aria-activedescendant")).toBe(wrap.id);
  expect(screen.getByRole("menuitem").getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(button);
  button.remove();
});

it("closes when the user turns the wheel outside it, and not when the app scrolls an area", () => {
  render(() => <div data-testid="table" />);
  const { onClose, menus } = mount();
  fireEvent.scroll(screen.getByTestId("table"));
  fireEvent.wheel(menus()[0]);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.wheel(screen.getByTestId("table"));
  expect(onClose).toHaveBeenCalledOnce();
});

it("scrolls a long menu to the item that an arrow key selects", () => {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  const { container } = mount();
  key("ArrowDown");
  expect(scrolled).toEqual([container.querySelector(".popup .item")]);
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

it("a right-click on an item opens no other menu", () => {
  const { container } = mount();
  const opensMenu = fireEvent.contextMenu(container.querySelector(".popup .item")!);
  expect(opensMenu).toBe(false);
});

it("keeps the focus in the menu when the user presses Tab", () => {
  mount();
  // The result is false when the menu prevents the default action of the browser.
  expect(key("Tab")).toBe(false);
});
