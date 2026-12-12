// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import CodeEditor, { type EditorHandle } from "./CodeEditor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount() {
  vi.useFakeTimers();
  let signal!: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof signal, options?: IntersectionObserverInit) {
      if (options?.rootMargin === "800px 0px") signal = callback;
    }
    observe() {}
    disconnect() {}
  });
  const [text, setText] = createSignal("original");
  const save = vi.fn((next: string) => { setText(next); });
  let editor!: EditorHandle;
  const { container } = render(() => <CodeEditor interpreter={null} value={text()} onRun={() => {}}
    onSave={save} handleRef={handle => { if (handle) editor = handle; }} />);
  const show = async () => {
    signal([{ isIntersecting: true }]);
    await vi.dynamicImportSettled();
    return EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  };
  const hide = async () => {
    signal([{ isIntersecting: false }]);
    await vi.advanceTimersByTimeAsync(1600);
  };
  return { container, show, hide, editor, save, setText };
}

it("saves pending text before release and restores selection and undo after scrolling back", async () => {
  const { show, hide, container, editor, save } = await mount();
  const first = await show();
  first.dispatch({ changes: { from: 0, insert: "new " }, selection: { anchor: 2, head: 5 } });
  await hide();
  expect(save).toHaveBeenCalledExactlyOnceWith("new original");
  expect(container.querySelector(".cm-editor")).toBeNull();
  expect(editor.text()).toBe("new original");
  const second = await show();
  expect(second).not.toBe(first);
  expect(second.state.selection.main).toMatchObject({ anchor: 2, head: 5 });
  expect(undo(second)).toBe(true);
  expect(second.state.doc.toString()).toBe("original");
});

it("keeps a focused editor alive and drops obsolete undo after a remote edit", async () => {
  const { show, hide, container, setText } = await mount();
  const first = await show();
  first.focus();
  first.dispatch({ changes: { from: 0, insert: "new " } });
  await hide();
  expect(container.querySelector(".cm-editor")).toBe(first.dom);
  first.contentDOM.blur();
  await vi.advanceTimersByTimeAsync(900);
  expect(container.querySelector(".cm-editor")).toBeNull();
  setText("remote");
  const second = await show();
  expect(second.state.doc.toString()).toBe("remote");
  expect(undo(second)).toBe(false);
});
