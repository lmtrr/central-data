// @vitest-environment jsdom
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import RenameInput from "./RenameInput";

it("does not end a rename with the keys of an input method", () => {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  render(() => <RenameInput name="old" onCommit={onCommit} onCancel={onCancel} />);
  const input = screen.getByRole("textbox");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect([onCommit, onCancel].map((f) => f.mock.calls)).toEqual([[], []]);
  fireEvent.input(input, { target: { value: "mới" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onCommit).toHaveBeenCalledWith("mới");
});
