// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearMessages, messages } from "../status";
import PasswordField from "./PasswordField";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const MASK = "••••••••";
const [value, setValue] = createSignal("");
let field: HTMLInputElement;

beforeEach(() => {
  setValue("");
  invoke.mockReset().mockResolvedValue("pw");
});
afterEach(() => { cleanup(); clearMessages(); });

function open(stored: boolean) {
  const { container } = render(() =>
    <PasswordField value={value()} onInput={setValue} stored={stored} account="c1:zeppelin" owner="Prod" />);
  field = container.querySelector("input")!;
}

const type = (text: string) => fireEvent.input(field, { target: { value: text } });
const click = (title: string) => fireEvent.click(screen.getByTitle(title));

it("shows typed text without a question to the device", () => {
  open(false);
  expect(screen.queryByTitle("Show password")).toBeNull();
  type("new");
  click("Show password");
  expect([field.type, field.value]).toEqual(["text", "new"]);
  click("Hide password");
  expect([field.type, value()]).toEqual(["password", "new"]);
  expect(invoke).not.toHaveBeenCalled();
});

it("shows the stored password after the device confirms, and removes it from the form when the user hides it", async () => {
  open(true);
  expect(field.value).toBe(MASK);
  click("Show password");
  await waitFor(() => expect([field.type, field.value]).toEqual(["text", "pw"]));
  expect(invoke).toHaveBeenCalledWith("secret_reveal", { connectionId: "c1:zeppelin", reason: 'show the password of "Prod"' });
  click("Hide password");
  expect([field.type, field.value, value()]).toEqual(["password", MASK, ""]);
});

it("keeps a change of the shown password when the user hides it", async () => {
  open(true);
  click("Show password");
  await screen.findByTitle("Hide password");
  type("pw2");
  click("Hide password");
  expect(value()).toBe("pw2");
});

it("does not show the password when the user closes the prompt or when the keychain fails", async () => {
  open(true);
  invoke.mockResolvedValueOnce(null);
  click("Show password");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  invoke.mockRejectedValueOnce("no keychain");
  click("Show password");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["no keychain"]));
  expect([field.type, value()]).toEqual(["password", ""]);
});

it("does not replace the text that the user types before the stored password arrives", async () => {
  let answer = (_: string) => {};
  invoke.mockReturnValue(new Promise<string>((resolve) => { answer = resolve; }));
  open(true);
  click("Show password");
  type("typed");
  answer("pw");
  await new Promise((resolve) => setTimeout(resolve));
  expect(value()).toBe("typed");
});
