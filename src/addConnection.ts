import { showSidebar, sidebarMode, state } from "./store";

export const OPEN_CONNECTION_MENU_EVENT = "open-connection-menu";

/** Opens the dialog of the menu item, or the menu without an item. The connection list must be visible, because it owns the menu. */
export function requestAddConnection(menuId?: string): void {
  if (!state.sidebarVisible || sidebarMode() !== "connections") showSidebar("connections");
  setTimeout(() => window.dispatchEvent(new CustomEvent<string | undefined>(OPEN_CONNECTION_MENU_EVENT, { detail: menuId })), 0);
}
