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
