import { createEffect, createRoot, createSignal } from "solid-js";
import { setSetting, setting } from "./store";

export type ThemeChoice = "system" | "dark" | "light";
export type ThemeName = "dark" | "light";

export interface Appearance {
  theme: ThemeChoice;
  // An empty font name is the system font.
  uiFont: string;
  uiScale: number;
  codeFont: string;
  codeFontSize: number;
}

export const APPEARANCE_DEFAULTS: Appearance = {
  theme: "dark",
  uiFont: "",
  uiScale: 100,
  codeFont: "",
  codeFontSize: 12,
};

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];
export const UI_SCALES = [80, 90, 100, 110, 125, 150];
export const CODE_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18];
export const UI_FONTS = ["Helvetica Neue", "Avenir Next", "Inter", "Lucida Grande", "Verdana", "Optima", "Georgia"];
export const CODE_FONTS = [
  "Menlo", "Monaco", "JetBrains Mono", "Fira Code", "Source Code Pro", "Cascadia Code", "IBM Plex Mono", "Hack",
  "Courier New",
];

const SYSTEM_UI_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const SYSTEM_CODE_FONT = 'ui-monospace, "SF Mono", Menlo, monospace';
const DARK_QUERY = "(prefers-color-scheme: dark)";
const PERCENT = 100;

export const [themeName, setThemeName] = createSignal<ThemeName>("dark");

export function appearance(): Appearance {
  const d = APPEARANCE_DEFAULTS;
  return {
    theme: setting("theme", d.theme),
    uiFont: setting("uiFont", d.uiFont),
    uiScale: setting("uiScale", d.uiScale),
    codeFont: setting("codeFont", d.codeFont),
    codeFontSize: setting("codeFontSize", d.codeFontSize),
  };
}

/** The scale of the page. The native drop position needs it. */
export const uiZoom = () => appearance().uiScale / PERCENT;

const fontStack = (name: string, system: string) => (name ? `"${name}", ${system}` : system);

function resolveTheme(choice: ThemeChoice): ThemeName {
  if (choice !== "system") return choice;
  return window.matchMedia?.(DARK_QUERY).matches === false ? "light" : "dark";
}

// The native window follows the theme too: its title bar material, menus, and system dialogs.
async function applyToWindow(choice: ThemeChoice, zoom: number): Promise<void> {
  try {
    const [{ getCurrentWindow }, { getCurrentWebview }] = await Promise.all([
      import("@tauri-apps/api/window"),
      import("@tauri-apps/api/webview"),
    ]);
    await getCurrentWindow().setTheme(choice === "system" ? null : choice);
    await getCurrentWebview().setZoom(zoom);
  } catch {
    // not a tauri window (dev:mock)
  }
}

export function applyAppearance(a: Appearance): void {
  const root = document.documentElement;
  const theme = resolveTheme(a.theme);
  const zoom = a.uiScale / PERCENT;
  root.dataset.theme = theme;
  setThemeName(theme);
  root.style.setProperty("--ui-font", fontStack(a.uiFont, SYSTEM_UI_FONT));
  root.style.setProperty("--mono", fontStack(a.codeFont, SYSTEM_CODE_FONT));
  root.style.setProperty("--code-size", `${a.codeFontSize}px`);
  root.style.setProperty("--ui-zoom", String(zoom));
  void applyToWindow(a.theme, zoom);
}

/** Applies the settings now, and again after each change of a setting or of the macOS theme. */
export function installAppearance(): void {
  createRoot(() => createEffect(() => applyAppearance(appearance())));
  window.matchMedia?.(DARK_QUERY).addEventListener("change", () => applyAppearance(appearance()));
}

export function resetAppearance(): void {
  for (const key of Object.keys(APPEARANCE_DEFAULTS)) setSetting(key, undefined);
}

/** One step larger (1) or smaller (-1). A step of 0 goes back to 100 %. */
export function stepUiScale(step: 1 | -1 | 0): void {
  if (step === 0) { setSetting("uiScale", APPEARANCE_DEFAULTS.uiScale); return; }
  const current = UI_SCALES.indexOf(appearance().uiScale);
  const index = current < 0 ? UI_SCALES.indexOf(APPEARANCE_DEFAULTS.uiScale) : current;
  const next = Math.min(Math.max(index + step, 0), UI_SCALES.length - 1);
  setSetting("uiScale", UI_SCALES[next]);
}

const SAMPLE_TEXT = "mmmmmmmmmmlli 0123456789";
const GENERIC_FONTS = ["monospace", "serif"];

function textWidth(family: string): number {
  const span = document.createElement("span");
  span.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:72px ${family}`;
  span.textContent = SAMPLE_TEXT;
  document.body.append(span);
  const width = span.offsetWidth;
  span.remove();
  return width;
}

// A font that is not on this Mac draws with the generic font, so the width of the text stays the same.
export function isFontInstalled(name: string): boolean {
  return GENERIC_FONTS.some((generic) => {
    const genericWidth = textWidth(generic);
    return genericWidth === 0 || textWidth(`"${name}", ${generic}`) !== genericWidth;
  });
}
