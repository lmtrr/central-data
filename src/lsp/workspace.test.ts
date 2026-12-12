// @vitest-environment jsdom
import { LSPClient } from "@codemirror/lsp-client";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { NotebookWorkspace } from "./workspace";

it("applies a rename to a cell that has no editor", () => {
  const write = vi.fn();
  const workspace = new NotebookWorkspace(new LSPClient(), vi.fn());
  workspace.register("cell:a", "python", "print(df)", write);
  workspace.updateFile("cell:a", { changes: { from: 6, to: 8, insert: "rows" } });
  expect(write).toHaveBeenCalledWith("print(rows)");
  workspace.unregister("cell:a");
  expect(workspace.getFile("cell:a")).toBeNull();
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
