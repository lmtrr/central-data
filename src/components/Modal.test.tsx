// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSignal, Show } from "solid-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import DialogHost from "./DialogHost";
import Modal from "./Modal";

const onClose = vi.fn();
const onEnter = vi.fn();
beforeEach(() => { onClose.mockReset(); onEnter.mockReset(); });
afterEach(cleanup);

function open() {
  const [shown, setShown] = createSignal(false);
  render(() => (
    <>
      <button onClick={() => setShown(true)}>Open</button>
      <Show when={shown()}>
        <Modal label="Test" onClose={() => { onClose(); setShown(false); }} onEnter={onEnter}>
          <input aria-label="Enabled" type="checkbox" />
          <input aria-label="Name" autofocus />
          <button disabled>Later</button>
          <button>Cancel</button>
        </Modal>
      </Show>
    </>
  ));
  screen.getByText("Open").focus();
  fireEvent.click(screen.getByText("Open"));
}

const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });

it("takes the focus, closes with Escape and gives the focus back", () => {
  open();
  expect(document.activeElement).toBe(screen.getByLabelText("Name"));
  press("Escape");
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByText("Open"));
});

it("keeps the focus inside with Tab", () => {
  open();
  press("Tab");
  expect(document.activeElement).toBe(screen.getByText("Cancel"));
  press("Tab");
  expect(document.activeElement).toBe(screen.getByLabelText("Enabled"));
  press("Tab", { shiftKey: true });
  expect(document.activeElement).toBe(screen.getByText("Cancel"));
});

it("accepts Enter in a field, but not on a button or during text composition", () => {
  open();
  press("Enter", { isComposing: true });
  screen.getByText("Cancel").focus();
  press("Enter");
  expect(onEnter).not.toHaveBeenCalled();
  screen.getByLabelText("Name").focus();
  press("Enter");
  expect(onEnter).toHaveBeenCalledOnce();
});

it("keeps the keys away from the shortcuts of the window", () => {
  const shortcut = vi.fn();
  window.addEventListener("keydown", shortcut);
  open();
  // The result is false when the page takes the event, and then the window stays open.
  expect(press("w", { metaKey: true })).toBe(false);
  window.removeEventListener("keydown", shortcut);
  expect(shortcut).not.toHaveBeenCalled();
});

it.each([
  ["Escape", () => press("Escape")],
  ["a click outside", () => fireEvent.mouseDown(screen.getByRole("dialog").parentElement!)],
])("asks before %s closes a dialog with changes", async (_way, leave) => {
  render(() => <>
    <Modal label="Test" onClose={onClose} hasChanges={() => true}><input aria-label="Name" /></Modal>
    <DialogHost />
  </>);
  // The browser keeps the focus in the question only when the page stops the default action.
  expect(leave()).toBe(false);
  fireEvent.click(await screen.findByText("Cancel"));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  leave();
  fireEvent.click(await screen.findByText("Discard"));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it("does not close and does not ask while it is busy", () => {
  render(() => <>
    <Modal label="Test" busy onClose={onClose} hasChanges={() => true}><input aria-label="Name" /></Modal>
    <DialogHost />
  </>);
  press("Escape");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it("ignores the Enter key that ends the input of a character and the repeats of a held key", () => {
  open();
  // WebKit ends the composition before it sends this key.
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- WebKit marks the key that ends a composition only with this field
  press("Enter", { keyCode: 229 });
  press("Enter", { repeat: true });
  expect(onEnter).not.toHaveBeenCalled();
  press("Enter");
  expect(onEnter).toHaveBeenCalledOnce();
});
