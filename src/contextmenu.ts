import { createSignal } from "solid-js";
import { isTauri } from "@tauri-apps/api/core";
import type { MenuItem } from "./components/PopupMenu";

export interface FallbackMenu {
  x: number;
  y: number;
  items: MenuItem[];
}

export const [fallbackMenu, setFallbackMenu] = createSignal<FallbackMenu | null>(null);

// The app draws its own menu. A native menu cannot show the item icons.
export function openContextMenu(e: MouseEvent, items: MenuItem[]): void {
  e.preventDefault();
  e.stopPropagation();
  setFallbackMenu({ x: e.clientX, y: e.clientY, items });
}

export async function copyText(text: string): Promise<void> {
  if (isTauri()) {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
    return;
  }
  await navigator.clipboard.writeText(text);
}
