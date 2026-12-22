import { reportError } from "./status";

// WebKit reports this when a layout needs one more frame. It has no effect for the user.
const HARMLESS = /^ResizeObserver loop/;

/** Shows the errors that no other code handles, for example a refused clipboard. */
export function reportUnexpectedErrors(): void {
  window.addEventListener("unhandledrejection", (event) => reportError(event.reason));
  window.addEventListener("error", (event) => {
    if (HARMLESS.test(event.message)) return;
    reportError(event.error ?? event.message);
  });
}

export function showStartFailure(reason: unknown): void {
  const text = document.createElement("div");
  text.className = "view-error";
  text.textContent = `Central Data cannot start. ${String(reason)}`;
  document.body.replaceChildren(text);
}
