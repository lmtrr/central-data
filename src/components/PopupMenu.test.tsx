// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { createSignal, Show } from "solid-js";
import { render, fireEvent, cleanup, screen } from "@solidjs/testing-library";
import PopupMenu, { type MenuItem } from "./PopupMenu";

beforeEach(() => cleanup());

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
