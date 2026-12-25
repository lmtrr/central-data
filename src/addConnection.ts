import { showSidebar, sidebarMode } from "./sidebar";
import { state } from "./store";

export const OPEN_CONNECTION_MENU_EVENT = "open-connection-menu";
export const EDIT_CONNECTION_EVENT = "edit-connection";

export interface AddConnectionRequest {
  menuId?: string;
  /** The button that gets the menu below it. */
  anchor?: HTMLElement;
}

/** The connection list must be visible, because it owns the menu and the dialogs. */
function sendToConnectionList<T>(event: string, detail: T): void {
  if (!state.sidebarVisible || sidebarMode() !== "connections") showSidebar("connections");
  setTimeout(() => window.dispatchEvent(new CustomEvent<T>(event, { detail })), 0);
}

/** Opens the dialog of the menu item, or the menu without an item. */
export function requestAddConnection(request: AddConnectionRequest = {}): void {
  sendToConnectionList(OPEN_CONNECTION_MENU_EVENT, request);
}

export function requestEditConnection(id: string): void {
  sendToConnectionList(EDIT_CONNECTION_EVENT, id);
}
