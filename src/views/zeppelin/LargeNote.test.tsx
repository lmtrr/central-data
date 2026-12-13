// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("releases untouched cards outside the viewport and keeps interactive cards", async () => {
  let notify!: (entries: unknown[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify, options: IntersectionObserverInit) {
      if (options.rootMargin === "1200px 0px") notify = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const paragraphs = Array.from({ length: 200 }, (_, i) => ({ id: String(i), text: `value_${i}` }));
  call.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Big", paragraphs } : null);
  const { container } = render(() =>
    <ZeppelinView conn={{ type: "zeppelin", authType: "none", id: "local", name: "Local" }} tabKey="test:big" noteId="n" />);
  await waitFor(() => expect(container.querySelector(".pblock")).toBeTruthy());
  const entering = [...container.querySelectorAll(".cell-placeholder")].slice(0, 2);
  notify(entering.map(target => ({ target, isIntersecting: true })));
  const cards = container.querySelectorAll(".pblock");
  fireEvent.pointerDown(cards[2]);
  notify([cards[1], cards[2]].map(target => ({ target, isIntersecting: false, boundingClientRect: { height: 220 } })));
  expect(cards[2].isConnected).toBe(true);
  expect(cards[1].isConnected).toBe(false);
  const placeholder = container.querySelector<HTMLElement>('[data-cell="1"]')!;
  expect(placeholder.style.height).toContain("220px");
  notify([{ target: placeholder, isIntersecting: true }]);
  expect(container.querySelectorAll(".pblock")).toHaveLength(cards.length);
});

it("keeps the number of cards bounded across repeated viewport changes", async () => {
  let notify!: (entries: unknown[]) => void;
  const observed = new Set<HTMLElement>();
  vi.stubGlobal("IntersectionObserver", class {
    readonly cards: boolean;
    constructor(callback: typeof notify, options: IntersectionObserverInit) {
      this.cards = options.rootMargin === "1200px 0px";
      if (this.cards) notify = callback;
    }
    observe(el: HTMLElement) { if (this.cards) observed.add(el); }
    unobserve(el: HTMLElement) { observed.delete(el); }
    disconnect() { if (this.cards) observed.clear(); }
  });
  const paragraphs = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), text: `value_${i}` }));
  call.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Big", paragraphs } : null);
  const { unmount } = render(() =>
    <ZeppelinView conn={{ type: "zeppelin", authType: "none", id: "local", name: "Local" }} tabKey="test:big" noteId="n" />);
  await waitFor(() => expect(observed.size).toBe(1000));
  for (let step = 0; step < 100; step++) {
    const nodes = [...observed];
    const visible = nodes.filter(el => el.classList.contains("pblock"));
    const enter = nodes.filter(el => el.classList.contains("cell-placeholder")).slice(0, 10);
    notify([...visible, ...enter].map(target => ({
      target, isIntersecting: enter.includes(target), boundingClientRect: { height: 180 },
    })));
    expect(observed.size).toBe(1000);
    expect(visible.length).toBeLessThanOrEqual(12);
  }
  unmount();
  expect(observed.size).toBe(0);
}, 20000);

it.each([500, 1000])("limits initial rendering and can jump to the last of %i cells", async count => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const paragraphs = Array.from({ length: count }, (_, i) => ({
    id: String(i), text: `%python\nvalue_${i} = ${i}`, status: "FINISHED",
    results: { code: "SUCCESS", msg: [{ type: "TEXT", data: String(i) }] },
  }));
  call.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Big", paragraphs } : null);
  const start = performance.now();
  const { container, getByLabelText } = render(() =>
    <ZeppelinView conn={{ type: "zeppelin", authType: "none", id: "local", name: "Local" }} tabKey="test:big" noteId="n" />);
  await waitFor(() => expect(container.querySelector(".pblock")).toBeTruthy(), { timeout: 15000 });
  const elapsed = performance.now() - start;
  const blocks = container.querySelectorAll(".pblock").length;
  console.info(`${count} cells: ${elapsed.toFixed()} ms to initial DOM, ${blocks} blocks, ${container.querySelectorAll("*").length} elements`);
  expect(blocks).toBeLessThan(30);
  fireEvent.keyDown(container.querySelector(".zeppelin-view")!, { code: "KeyF", key: "F", shiftKey: true, ctrlKey: true });
  const input = getByLabelText("Search notebook");
  fireEvent.input(input, { target: { value: `value_${count - 1}` } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(container.querySelector(".pblock.selected .cm-content")?.textContent).toContain(`value_${count - 1}`));
}, 20000);
