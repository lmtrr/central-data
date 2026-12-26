// @vitest-environment jsdom
import { LSPClient } from "@codemirror/lsp-client";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { NotebookWorkspace } from "./workspace";
import { dialogRequest, resolveDialog } from "../dialogs";

it("previews all replacements on the same line together", async () => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("a", "python", "df = df.cache()", vi.fn());
  const pending = workspace.reviewRename({ changes: { a: [5, 0].map(character => ({
    range: { start: { line: 0, character }, end: { line: 0, character: character + 2 } }, newText: "orders",
  })) } });
  const preview = dialogRequest()?.edits;
  resolveDialog(null);
  await pending;
  expect(preview).toEqual([{ label: "a:1", before: "df = df.cache()", after: "orders = orders.cache()" }]);
});

it("rejects a stale range even after the last visible preview line", async () => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("a", "python", "df\n".repeat(13), vi.fn());
  const pending = workspace.reviewRename({ changes: { a: Array.from({ length: 13 }, (_, line) => ({
    range: { start: { line, character: 0 }, end: { line, character: line === 12 ? 4 : 2 } }, newText: "orders",
  })) } });
  const dialog = dialogRequest();
  resolveDialog(true);
  expect(await pending).toBe(false);
  expect(dialog).toBeNull();
});

const edit = (from: [number, number], to: [number, number], newText = "x") => ({
  range: { start: { line: from[0], character: from[1] }, end: { line: to[0], character: to[1] } }, newText,
});

it.each([
  ["overlap", [edit([0, 0], [0, 3]), edit([0, 2], [0, 4])]],
  ["end before their start", [edit([1, 1], [0, 1])]],
  ["start before the first line", [edit([-1, 0], [0, 1])]],
  ["end after the last line", [edit([1, 0], [2, 0])]],
  ["have a position that is not a number", [edit([0, NaN], [0, 1])]],
])("refuses edits that %s", async (_reason, edits) => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("a", "python", "abcd\nef", vi.fn());
  const pending = workspace.reviewRename({ changes: { a: edits } });
  expect(dialogRequest()).toBeNull();
  expect(await pending).toBe(false);
});

it("previews an edit of more than one line, and counts the edits that the preview does not show", async () => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("a", "python", "one(\n  df)\ndf", vi.fn());
  workspace.register("b", "python", "df df\n".repeat(12), vi.fn());
  const inB = Array.from({ length: 12 }, (_, line) => [edit([line, 0], [line, 2]), edit([line, 3], [line, 5])]).flat();
  const pending = workspace.reviewRename({ changes: { a: [edit([0, 3], [1, 4], "[rows")], b: inB } });
  const dialog = dialogRequest();
  resolveDialog(null);
  await pending;
  expect(dialog?.title).toBe("Rename: 25 edits in 2 cells");
  expect(dialog?.edits?.slice(0, 2)).toEqual([
    { label: "a:1", before: "one(\n  df)", after: "one[rows)" }, { label: "b:1", before: "df df", after: "x x" },
  ]);
  expect(dialog?.message).toBe("2 more changes");
});

it.each(["apply", "cancel", "edited"])("previews rename changes before accepting them: %s", async action => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("cell:a", "python", "print(df)", vi.fn());
  const pending = workspace.reviewRename({ changes: { "cell:a": [{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 8 } }, newText: "orders" }] } });
  expect(dialogRequest()?.edits).toEqual([{ label: "cell:a:1", before: "print(df)", after: "print(orders)" }]);
  if (action === "edited") workspace.register("cell:a", "python", "print(other)", vi.fn());
  resolveDialog(action === "cancel" ? null : true);
  expect(await pending).toBe(action === "apply");
});

it.each([true, false])("reverts a rename only if all target cells match (changed: %s)", changed => {
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  const write = vi.fn();
  for (const uri of ["a", "b"]) {
    workspace.register(uri, "python", "df", write);
    workspace.updateFile(uri, { changes: { from: 0, to: 2, insert: "orders" }, userEvent: "rename" });
  }
  if (changed) workspace.register("b", "python", "newer", write);
  write.mockClear();
  workspace.undoRename("a");
  expect(write.mock.calls).toEqual(changed ? [] : [["df"], ["df"]]);
});

it("applies a rename to a cell that has no editor", () => {
  const write = vi.fn();
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("cell:a", "python", "print(df)", write);
  workspace.updateFile("cell:a", { changes: { from: 6, to: 8, insert: "rows" } });
  expect(write).toHaveBeenCalledWith("print(rows)");
  workspace.unregister("cell:a");
  expect(workspace.getFile("cell:a")).toBeNull();
});

it("previews a definition before mounting its off-screen editor", async () => {
  const view = new EditorView({ doc: "val df = 1" });
  const reveal = vi.fn(async (uri: string) => workspace.openFile(uri, "scala", view));
  const workspace: NotebookWorkspace = new NotebookWorkspace(new LSPClient(), reveal);
  workspace.register("cell:b", "scala", "val df = 1", vi.fn());
  try {
    const pending = workspace.previewDefinition("cell:b", 0, 4);
    expect(dialogRequest()?.message).toBe("val df = 1");
    expect(reveal).not.toHaveBeenCalled();
    resolveDialog(true);
    await pending;
    expect(view.state.selection.main.head).toBe(4);
  } finally { view.destroy(); }
});

it("loads an off-screen cell for a jump to its definition", async () => {
  const view = new EditorView({ doc: "df = 1" });
  const workspace: NotebookWorkspace = new NotebookWorkspace(new LSPClient(), async uri => workspace.openFile(uri, "python", view));
  workspace.register("cell:a", "python", "df = 1", vi.fn());
  try {
    expect(await workspace.displayFile("cell:a")).toBe(view);
  } finally {
    view.destroy();
  }
});
