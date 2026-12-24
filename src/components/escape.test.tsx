// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { closeOnEscape } from "./escape";

afterEach(cleanup);

function Layer(props: { onClose: () => void }) {
  let element: HTMLDivElement | undefined;
  closeOnEscape(() => element, () => props.onClose());
  return <div ref={element} />;
}

it("closes a shown layer with Escape, and leaves the key to the page when the tab of the layer is hidden", () => {
  const close = vi.fn();
  const { container } = render(() => <div><Layer onClose={close} /></div>);
  const tab = container.firstElementChild as HTMLElement;
  tab.style.display = "none";
  // The result is false when the layer prevents the default action.
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  expect(close).not.toHaveBeenCalled();
  tab.style.display = "";
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

it("leaves an Escape that ends a text composition to the input method", () => {
  const close = vi.fn();
  render(() => <Layer onClose={close} />);
  expect(fireEvent.keyDown(document.body, { key: "Escape", isComposing: true })).toBe(true);
  expect(close).not.toHaveBeenCalled();
});
