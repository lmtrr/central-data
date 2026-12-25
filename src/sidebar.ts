import { createSignal } from "solid-js";
import { saveState, setState, state } from "./store";

export type SidebarMode = "connections" | "notebooks" | "databases";

export const [sidebarMode, setSidebarModeRaw] = createSignal<SidebarMode>("connections");

export function toggleSidebar(): void {
  setState("sidebarVisible", !state.sidebarVisible);
  saveState();
}

export function showSidebar(mode: SidebarMode): void {
  if (state.sidebarVisible && sidebarMode() === mode) {
    setState("sidebarVisible", false);
  } else {
    setState("sidebarVisible", true);
  }
  setSidebarModeRaw(mode);
  saveState();
}
