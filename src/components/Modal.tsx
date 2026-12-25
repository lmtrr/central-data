import { onCleanup, onMount, type JSX } from "solid-js";
import { isComposingKey } from "../composition";
import { confirmDiscard } from "../dialogs";

const TABBABLE = ["button", "input", "select", "textarea", "a[href]", "[tabindex]"]
  .map((selector) => `${selector}:not(:disabled):not([tabindex="-1"])`).join(", ");

interface Props {
  label: string;
  class?: string;
  role?: "dialog" | "alertdialog";
  /** Shows the dialog above a different dialog. */
  top?: boolean;
  onClose: () => void;
  /** Asks before Escape or a click outside the dialog closes it. */
  hasChanges?: () => boolean;
  /** Keeps the dialog open while it saves or sends. */
  busy?: boolean;
  /** Runs when the user presses Enter in a field. */
  onEnter?: () => void;
  children: JSX.Element;
}

/** The element with the "autofocus" attribute gets the focus first. */
export default function Modal(props: Props) {
  let modal!: HTMLDivElement;
  const previous = document.activeElement;
  const tabbable = () => [...modal.querySelectorAll<HTMLElement>(TABBABLE)];

  onMount(() => (modal.querySelector<HTMLElement>("[autofocus]") ?? tabbable()[0] ?? modal).focus());
  onCleanup(() => {
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  });

  async function leave() {
    if (props.busy) return;
    if (props.hasChanges?.() && !await confirmDiscard()) return;
    props.onClose();
  }

  // WebKit skips the buttons with Tab by default, and then the focus goes to the page behind the dialog.
  function moveFocus(step: 1 | -1) {
    const elements = tabbable();
    const from = elements.indexOf(document.activeElement as HTMLElement);
    const next = elements.at(from === -1 && step === -1 ? -1 : (from + step) % elements.length);
    next?.focus();
    if (next instanceof HTMLInputElement) next.select();
  }

  function onKeyDown(e: KeyboardEvent) {
    e.stopPropagation();
    // The menu of macOS closes the window when the page does not take this shortcut.
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w") { e.preventDefault(); return; }
    if (isComposingKey(e) || e.defaultPrevented) return;
    if (e.key === "Escape") { e.preventDefault(); if (!e.repeat) void leave(); return; }
    if (e.key === "Tab") { e.preventDefault(); moveFocus(e.shiftKey ? -1 : 1); return; }
    if (e.key !== "Enter") return;
    // The key can still be down from the action that opened the dialog.
    if (e.repeat && e.target instanceof HTMLButtonElement) { e.preventDefault(); return; }
    if (props.onEnter && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (!e.repeat) props.onEnter();
    }
  }

  return (
    <div class={`modal-overlay ${props.top ? "top" : ""}`} onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // The browser would take the focus away from the question.
        e.preventDefault();
        // The second click of a double click can be meant for a dialog that is gone.
        if (e.detail <= 1) void leave();
      }}>
      <div ref={modal} class={`modal ${props.class ?? ""}`} role={props.role ?? "dialog"} aria-modal="true" aria-label={props.label} tabIndex={-1}>
        {props.children}
      </div>
    </div>
  );
}
