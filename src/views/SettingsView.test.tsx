// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { setState } from "../store";
import SettingsView from "./SettingsView";

vi.mock("../appearance", async (original) => ({ ...(await original<object>()), isFontInstalled: () => true }));
afterEach(() => { cleanup(); setState("settings", {}); });

const fontSelect = (label: string) =>
  screen.getByText(label).closest(".setting-row")!.querySelector("select")!;
const shown = (label: string) => fontSelect(label).selectedOptions[0].textContent;

it.each([
  { label: "Code font", key: "codeFont", saved: "Menlo", picked: "Monaco", system: "System monospace" },
  { label: "Interface font", key: "uiFont", saved: "Verdana", picked: "Georgia", system: "System font" },
])("shows the saved and the selected $label, and goes back to the system font", ({ label, key, saved, picked, system }) => {
  setState("settings", { [key]: saved });
  render(() => <SettingsView />);
  expect(shown(label)).toBe(saved);
  fireEvent.change(fontSelect(label), { target: { value: picked } });
  expect(shown(label)).toBe(picked);
  fireEvent.change(fontSelect(label), { target: { value: "" } });
  expect(shown(label)).toBe(system);
});
