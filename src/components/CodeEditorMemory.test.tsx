// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import CodeEditor, { type EditorHandle } from "./CodeEditor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(initial = "original", interpreter: string | null = null) {
  vi.useFakeTimers();
  let signal!: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof signal, options?: IntersectionObserverInit) {
      if (options?.rootMargin === "800px 0px") signal = callback;
    }
    observe() {}
    disconnect() {}
  });
  const [text, setText] = createSignal(initial);
  const copied = vi.fn();
  const save = vi.fn((next: string) => { setText(next); });
  let editor!: EditorHandle;
  const { container } = render(() => <CodeEditor interpreter={interpreter} value={text()} onRun={() => {}} onCopySelection={copied}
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
  return { container, show, hide, editor, save, setText, copied };
}

it("keeps a folded Python block across editor release and unfolds it on request", async () => {
  const { show, hide, container } = await mount("def f():\n    return 1\n", "python");
  const view = await show();
  fireEvent.keyDown(view.contentDOM, { key: "j", ctrlKey: true, altKey: true });
  expect(container.querySelector(".cm-foldPlaceholder")).toBeTruthy();
  await hide();
  const restored = await show();
  expect(restored).not.toBe(view);
  expect(container.querySelector(".cm-foldPlaceholder")).toBeTruthy();
  fireEvent.keyDown(restored.contentDOM, { key: "J", keyCode: 74, ctrlKey: true, altKey: true, shiftKey: true });
  expect(container.querySelector(".cm-foldPlaceholder")).toBeNull();
});

it("extends a syntax selection and copies only selected occurrences", async () => {
  const { show, copied } = await mount("print(total + total)", "python");
  const view = await show();
  view.dispatch({ selection: { anchor: 8 } });
  fireEvent.keyDown(view.contentDOM, { key: "E", keyCode: 69, ctrlKey: true, shiftKey: true });
  expect(view.state.selection.main).toMatchObject({ from: 6, to: 11 });
  fireEvent.keyDown(view.contentDOM, { key: "D", keyCode: 68, ctrlKey: true, shiftKey: true });
  expect(view.state.selection.ranges).toHaveLength(2);
  fireEvent.copy(view.contentDOM, { clipboardData: { clearData() {}, setData() {} } });
  expect(copied).toHaveBeenCalledExactlyOnceWith("total\ntotal");
});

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

it("shows a remote change in a focused editor without unsaved text and keeps the cursor", async () => {
  const { show, setText, save } = await mount();
  const view = await show();
  view.focus();
  view.dispatch({ selection: { anchor: 8 } });
  setText("new original");
  expect(view.state.doc.toString()).toBe("new original");
  expect(view.state.selection.main.head).toBe(12);
  expect(view.hasFocus).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(save).not.toHaveBeenCalled();
  expect(undo(view)).toBe(false);
});

it("applies a remote change after an input composition, not during it", async () => {
  const { show, setText } = await mount();
  const view = await show();
  view.focus();
  const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
  setText("remote");
  expect(view.state.doc.toString()).toBe("original");
  composing.mockReturnValue(false);
  view.contentDOM.blur();
  await vi.advanceTimersByTimeAsync(0);
  expect(view.state.doc.toString()).toBe("remote");
});

it("keeps unsaved text when a remote change arrives and saves it on blur", async () => {
  const { show, setText, save } = await mount();
  const view = await show();
  view.focus();
  view.dispatch({ changes: { from: 0, insert: "my " } });
  setText("remote");
  view.contentDOM.blur();
  await vi.advanceTimersByTimeAsync(1000);
  expect(save).toHaveBeenCalledExactlyOnceWith("my original");
  expect(view.state.doc.toString()).toBe("my original");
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

// WebKit can report an empty box as not visible, and then it reports nothing more.
it("shows the editor when the browser ignores empty boxes", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { this.callback([{ isIntersecting: target.textContent !== "" }]); }
    disconnect() {}
  });
  const { container } = render(() => <CodeEditor interpreter={null} value="select 1" onRun={() => {}} onSave={() => {}} />);
  await vi.waitFor(() => expect(container.querySelector(".cm-content")?.textContent).toBe("select 1"));
});
