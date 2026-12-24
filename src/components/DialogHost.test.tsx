// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import DialogHost from "./DialogHost";
import { confirmDialog, promptDialog, resolveDialog } from "../dialogs";

beforeEach(() => {
  cleanup();
  resolveDialog(null);
  render(() => <DialogHost />);
});

describe("in-app dialogs", () => {
  it("a confirm dialog resolves true from its confirm button", async () => {
    const answer = confirmDialog({ title: "Delete this?", confirmLabel: "Delete", danger: true });
    fireEvent.click(await screen.findByText("Delete"));
    expect(await answer).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Escape and Cancel resolve a confirm dialog as false", async () => {
    const escaped = confirmDialog({ title: "First" });
    fireEvent.keyDown(await screen.findByRole("alertdialog"), { key: "Escape" });
    expect(await escaped).toBe(false);
    const cancelled = confirmDialog({ title: "Second" });
    fireEvent.click(await screen.findByText("Cancel"));
    expect(await cancelled).toBe(false);
  });

  it("a dangerous confirm dialog gives the first focus to Cancel, other ones to the confirm button", async () => {
    void confirmDialog({ title: "Delete this?", confirmLabel: "Delete", danger: true });
    expect(document.activeElement).toBe(await screen.findByText("Cancel"));
    resolveDialog(null);
    void confirmDialog({ title: "Start this?", confirmLabel: "Start" });
    expect(document.activeElement).toBe(await screen.findByText("Start"));
  });

  it("a prompt dialog starts with its initial value and returns the typed text on Enter", async () => {
    const answer = promptDialog({ title: "Rename note", initialValue: "/old" });
    const input = (await screen.findByRole("alertdialog")).querySelector("input")!;
    expect(input.value).toBe("/old");
    expect(document.activeElement).toBe(input);
    fireEvent.input(input, { target: { value: "/new" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await answer).toBe("/new");
  });

  it("a prompt stays open with the typed text and an error until the value has no problem", async () => {
    const answer = promptDialog({
      title: "New folder", confirmLabel: "Create",
      problem: (name) => (name === "a/b" ? "A name cannot contain /" : null),
    });
    const input = (await screen.findByRole("alertdialog")).querySelector("input")!;
    fireEvent.input(input, { target: { value: " a/b " } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText("Create"));
    expect(screen.getByRole("alert").textContent).toBe("A name cannot contain /");
    expect(input.value).toBe(" a/b ");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    fireEvent.input(input, { target: { value: "ab" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await answer).toBe("ab");
  });

  it("a cancelled prompt returns null", async () => {
    const answer = promptDialog({ title: "New note" });
    fireEvent.click(await screen.findByText("Cancel"));
    expect(await answer).toBeNull();
  });
});
