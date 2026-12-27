// @vitest-environment jsdom
import { createSignal, Show } from "solid-js";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, fireEvent, cleanup, screen } from "@solidjs/testing-library";
import AddConnectionMenu from "./AddConnectionMenu";

beforeEach(cleanup);

const activeText = () =>
  document.querySelector(".add-conn-item.active .add-conn-label")?.textContent;

describe("add-connection menu keyboard model", () => {
  it("starts at the first item, and the arrow keys go around the ends of the list", () => {
    render(() => <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={vi.fn()} />);
    const input = document.querySelector(".add-conn-filter")!;
    expect(activeText()).toBe("Zeppelin");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(activeText()).toBe("Yandex Object Storage");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeText()).toBe("Spark History");
  });

  it("type 'spark' + Enter opens the form of the first Spark item", async () => {
    const onPick = vi.fn();
    render(() => <AddConnectionMenu x={10} y={10} onPick={onPick} onClose={vi.fn()} />);
    const input = document.querySelector(".add-conn-filter") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "spark" } });
    expect(activeText()).toBe("Spark History");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("spark-history");
  });

  it("type 'zeppelin' + Enter opens the Zeppelin form", async () => {
    const onPick = vi.fn();
    render(() => <AddConnectionMenu x={10} y={10} onPick={onPick} onClose={vi.fn()} />);
    const input = document.querySelector(".add-conn-filter") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "zeppelin" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("zeppelin");
  });
});

it("scrolls to the item that an arrow key selects", () => {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  render(() => <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={vi.fn()} />);
  fireEvent.keyDown(document.querySelector(".add-conn-filter")!, { key: "ArrowDown" });
  expect(scrolled).toEqual([document.querySelector(".add-conn-item.active")]);
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

it("moves into the window when it opens near the right and bottom edges", () => {
  const size = { offsetWidth: 260, offsetHeight: 440 };
  const spies = (["offsetWidth", "offsetHeight"] as const)
    .map((name) => vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(size[name]));
  render(() => <AddConnectionMenu x={window.innerWidth - 50} y={window.innerHeight - 50} onPick={() => {}} onClose={() => {}} />);
  spies.forEach((spy) => spy.mockRestore());
  const { left, top } = document.querySelector<HTMLElement>(".add-conn-menu")!.style;
  expect(parseFloat(left) + size.offsetWidth).toBeLessThan(window.innerWidth);
  expect(parseFloat(top) + size.offsetHeight).toBeLessThan(window.innerHeight);
});

it("tells a screen reader the selected service", () => {
  render(() => <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={vi.fn()} />);
  const input = screen.getByRole("combobox", { name: "Search services" });
  const selected = () => document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
  expect(selected()).toBe(screen.getByRole("option", { name: "Zeppelin", selected: true }));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(selected()).toBe(screen.getByRole("option", { selected: true }));
  expect(selected()?.textContent).toBe("Spark History");
  fireEvent.input(input, { target: { value: "no such service" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("No results");
});

it("gives the focus back to the button after Escape", () => {
  const [isOpen, setIsOpen] = createSignal(false);
  render(() => <><button onClick={() => setIsOpen(true)}>Add</button><Show when={isOpen()}>
    <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={() => setIsOpen(false)} />
  </Show></>);
  const button = screen.getByText("Add");
  button.focus();
  fireEvent.click(button);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(button);
});
