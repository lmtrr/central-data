// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, fireEvent, cleanup } from "@solidjs/testing-library";
import { flatMenu, firstEnabledIndex, nextEnabledIndex } from "../connections/menu";
import AddConnectionMenu from "./AddConnectionMenu";

beforeEach(cleanup);

const activeText = () =>
  document.querySelector(".add-conn-item.active .add-conn-label")?.textContent;

describe("add-connection menu keyboard model", () => {
  it("first enabled item in the full list is AWS EMR", () => {
    const items = flatMenu("");
    expect(firstEnabledIndex(items)).toBe(items.findIndex((i) => i.id === "emr"));
  });

  it("filter 'spark' -> first enabled match is the first Spark item", () => {
    const items = flatMenu("spark");
    expect(items.length).toBeGreaterThan(0);
    expect(firstEnabledIndex(items)).toBe(items.findIndex((i) => i.id === "spark-master"));
    expect(items[firstEnabledIndex(items)].enabled).toBe(true);
  });

  it("arrow movement never lands on a disabled item", () => {
    const items = flatMenu("");
    let i = firstEnabledIndex(items);
    for (let n = 0; n < items.length * 2; n++) {
      i = nextEnabledIndex(items, i, 1);
      expect(items[i].enabled).toBe(true);
    }
    i = firstEnabledIndex(items);
    for (let n = 0; n < items.length * 2; n++) {
      i = nextEnabledIndex(items, i, -1);
      expect(items[i].enabled).toBe(true);
    }
  });

  it("arrow down from Spark reaches Zeppelin, skipping all disabled", () => {
    const items = flatMenu("");
    const spark = items.findIndex((i) => i.id === "spark-history");
    const next = nextEnabledIndex(items, spark, 1);
    expect(items[next].id).toBe("zeppelin");
  });

  it("on open, highlight sits on the first ENABLED item", async () => {
    render(() => <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={vi.fn()} />);
    expect(activeText()).toBe("AWS EMR");
  });

  it("type 'spark' + Enter opens the form of the first Spark item", async () => {
    const onPick = vi.fn();
    render(() => <AddConnectionMenu x={10} y={10} onPick={onPick} onClose={vi.fn()} />);
    const input = document.querySelector(".add-conn-filter") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "spark" } });
    expect(activeText()).toBe("Spark Standalone");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith("spark-master");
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
