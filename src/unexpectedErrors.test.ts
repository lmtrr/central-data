// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it } from "vitest";
import { clearMessages, messages } from "./status";
import { reportUnexpectedErrors, showStartFailure } from "./unexpectedErrors";

beforeAll(reportUnexpectedErrors);
beforeEach(clearMessages);

const shown = () => messages().map((m) => `${m.kind}: ${m.text}`);

it("shows a promise that no code handles", () => {
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "clipboard refused" }));
  expect(shown()).toEqual(["error: clipboard refused"]);
});

it("shows an error that no code catches, but not a harmless layout message", () => {
  window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
  window.dispatchEvent(new ErrorEvent("error", { message: "x", error: new Error("broken") }));
  expect(shown()).toEqual(["error: Error: broken"]);
});

it("tells the user that the app cannot start", () => {
  showStartFailure(new Error("no store"));
  expect(document.body.textContent).toBe("Central Data cannot start. Error: no store");
});
