// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { appearance, installAppearance, resetAppearance, stepUiScale, themeName, UI_SCALES } from "./appearance";
import { setSetting } from "./store";

const nativeWindow = vi.hoisted(() => ({ setTheme: vi.fn(async () => {}), setZoom: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => nativeWindow }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => nativeWindow }));

const system = { matches: true, listeners: new Set<() => void>() };
window.matchMedia = (() => ({
  get matches() { return system.matches; },
  addEventListener: (_: string, listener: () => void) => { system.listeners.add(listener); },
})) as unknown as typeof window.matchMedia;

function setSystemTheme(isDark: boolean) {
  system.matches = isDark;
  system.listeners.forEach((listener) => listener());
}

const root = document.documentElement;
const variable = (name: string) => root.style.getPropertyValue(name);

installAppearance();
beforeEach(() => { resetAppearance(); setSystemTheme(true); });

it("applies each changed setting to the page and to the native window", async () => {
  setSetting("theme", "light");
  setSetting("codeFont", "Fira Code");
  setSetting("codeFontSize", 14);
  setSetting("uiScale", 125);
  expect(root.dataset.theme).toBe("light");
  expect(variable("--mono")).toMatch(/^"Fira Code", /);
  expect(variable("--code-size")).toBe("14px");
  expect(variable("--ui-zoom")).toBe("1.25");
  await vi.waitFor(() => expect(nativeWindow.setZoom).toHaveBeenLastCalledWith(1.25));
  expect(nativeWindow.setTheme).toHaveBeenLastCalledWith("light");
});

it("follows the theme of the system only when the user chose this", () => {
  setSystemTheme(false);
  expect(themeName()).toBe("dark");
  setSetting("theme", "system");
  expect(themeName()).toBe("light");
  setSystemTheme(true);
  expect(themeName()).toBe("dark");
});

it("changes the scale one step at a time, stops at the last step, and goes back to 100 %", () => {
  stepUiScale(1);
  expect(appearance().uiScale).toBe(110);
  UI_SCALES.forEach(() => stepUiScale(1));
  expect(appearance().uiScale).toBe(150);
  UI_SCALES.forEach(() => stepUiScale(-1));
  expect(appearance().uiScale).toBe(80);
  stepUiScale(0);
  expect(appearance().uiScale).toBe(100);
});
