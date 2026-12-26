// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import DialogHost from "./DialogHost";
import { confirmAtOnce, confirmDialog, dismissDialogs, promptDialog } from "../dialogs";

beforeEach(() => {
  cleanup();
  dismissDialogs();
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
    dismissDialogs();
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

  it("keeps the open dialog with its typed text, and shows the next one after the answer", async () => {
    const first = promptDialog({ title: "Rename", initialValue: "old" });
    const input = screen.getByRole("alertdialog").querySelector("input")!;
    fireEvent.input(input, { target: { value: "typed" } });
    const second = promptDialog({ title: "Next", initialValue: "next" });
    expect(screen.getByRole("alertdialog").querySelector("input")).toBe(input);
    expect(input.value).toBe("typed");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await first).toBe("typed");
    const nextInput = screen.getByRole("alertdialog").querySelector("input")!;
    expect(nextInput).not.toBe(input);
    expect(nextInput.value).toBe("next");
    expect(document.activeElement).toBe(nextInput);
    fireEvent.keyDown(nextInput, { key: "Enter" });
    expect(await second).toBe("next");
  });

  it.each<[string, (dialog: HTMLElement) => unknown]>([
    ["the second click of a double click", () => fireEvent.click(screen.getByText("OK"), { detail: 2 })],
    ["the second click outside the dialog", (dialog) => fireEvent.mouseDown(dialog.parentElement!, { detail: 2 })],
    // The browser clicks the focused button when the page does not stop the key.
    ["a held Enter key", () => fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true })
      && fireEvent.click(document.activeElement!)],
    ["a held Escape key", () => fireEvent.keyDown(document.activeElement!, { key: "Escape", repeat: true })],
  ])("does not answer the next dialog with %s", async (_, repeat) => {
    const first = confirmDialog({ title: "First" });
    void confirmDialog({ title: "Second" });
    fireEvent.click(screen.getByText("OK"), { detail: 1 });
    expect(await first).toBe(true);
    repeat(screen.getByRole("alertdialog"));
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("Second");
  });

  it("shows an urgent question above the open dialog, which keeps its typed text and its focus", async () => {
    void promptDialog({ title: "Rename" });
    const input = screen.getByRole("alertdialog").querySelector("input")!;
    fireEvent.input(input, { target: { value: "typed" } });
    const urgent = confirmAtOnce({ title: "Quit?" });
    void confirmDialog({ title: "Later" });
    expect(screen.getAllByRole("alertdialog").map((dialog) => dialog.getAttribute("aria-label"))).toEqual(["Rename", "Quit?"]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(await urgent).toBe(false);
    expect(screen.getByRole("alertdialog").querySelector("input")).toBe(input);
    expect(input.value).toBe("typed");
    expect(document.activeElement).toBe(input);
  });

  it("the field of a prompt has the name of the dialog, and it tells its error", async () => {
    void promptDialog({ title: "Rename note", problem: () => "The name is empty." });
    const input = await screen.findByRole("textbox", { name: "Rename note" });
    fireEvent.click(screen.getByText("OK"));
    expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toBe("The name is empty.");
  });

  it("a cancelled prompt returns null", async () => {
    const answer = promptDialog({ title: "New note" });
    fireEvent.click(await screen.findByText("Cancel"));
    expect(await answer).toBeNull();
  });
});
