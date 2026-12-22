import { showSidebar, sidebarMode, state } from "./store";

export const OPEN_CONNECTION_MENU_EVENT = "open-connection-menu";

/** Opens the menu of the connection list. The list must be visible, because it owns the menu. */
export function requestAddConnection(): void {
  if (!state.sidebarVisible || sidebarMode() === "databases") showSidebar("connections");
  setTimeout(() => window.dispatchEvent(new Event(OPEN_CONNECTION_MENU_EVENT)), 0);
}
