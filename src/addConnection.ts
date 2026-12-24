import { showSidebar, sidebarMode, state } from "./store";

export const OPEN_CONNECTION_MENU_EVENT = "open-connection-menu";

export interface AddConnectionRequest {
  menuId?: string;
  /** The button that gets the menu below it. */
  anchor?: HTMLElement;
}

/** Opens the dialog of the menu item, or the menu without an item. The connection list must be visible, because it owns the menu. */
export function requestAddConnection(request: AddConnectionRequest = {}): void {
  if (!state.sidebarVisible || sidebarMode() !== "connections") showSidebar("connections");
  setTimeout(() => window.dispatchEvent(new CustomEvent<AddConnectionRequest>(OPEN_CONNECTION_MENU_EVENT, { detail: request })), 0);
}
