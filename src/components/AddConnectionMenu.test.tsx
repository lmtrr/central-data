// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { flatMenu, firstEnabledIndex, nextEnabledIndex, connectionMenu } from "../connections/menu";
import AddConnectionMenu from "./AddConnectionMenu";

beforeEach(cleanup);

const activeText = () =>
  document.querySelector(".add-conn-item.active .add-conn-label")?.textContent;

describe("add-connection menu keyboard model", () => {
  it("first enabled item in the full list is HDFS", () => {
    const items = flatMenu("");
    expect(firstEnabledIndex(items)).toBe(items.findIndex((i) => i.id === "hdfs"));
  });

  it("filter 'spark' -> first enabled match is the Spark item", () => {
    const items = flatMenu("spark");
    expect(items.length).toBeGreaterThan(0);
    expect(firstEnabledIndex(items)).toBe(items.findIndex((i) => i.id === "spark-history"));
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

  it("on open, highlight sits on the first ENABLED item (not AWS EMR)", async () => {
    render(() => <AddConnectionMenu x={10} y={10} onPick={vi.fn()} onClose={vi.fn()} />);
    expect(activeText()).toBe("HDFS");
  });

  it("type 'spark' + Enter opens the Spark form", async () => {
    const onPick = vi.fn();
    render(() => <AddConnectionMenu x={10} y={10} onPick={onPick} onClose={vi.fn()} />);
    const input = document.querySelector(".add-conn-filter") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "spark" } });
    expect(activeText()).toBe("Spark");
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
