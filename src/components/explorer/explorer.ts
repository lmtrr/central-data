import RefreshCw from "lucide-solid/icons/refresh-cw";
import SearchIcon from "lucide-solid/icons/search";
import { CONNECTION_TYPE_LABELS, type Connection } from "../../connections/types";
import { openConnectionTab } from "../../store";
import { invalidateConnection } from "../../views/spark/query";
import { setPaletteOpen } from "../CommandPalette";
import type { MenuItem } from "../PopupMenu";
import type { NoteLists } from "./noteLists";
import type { TreeState } from "./treeState";
import type { Tunnels } from "./tunnels";

/** The state that the connection tree and the notebook tree share. */
export interface Explorer {
  tree: TreeState;
  notes: NoteLists;
  tunnels: Tunnels;
}

export const SEPARATOR: MenuItem = { label: "", separator: true };

export const searchItem: MenuItem = {
  label: "Search…", icon: SearchIcon, accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen(true),
};

// A URL can hold a login before the host, and a token in the query.
const publicUrl = (url: string) => url.replace(/^([a-z][a-z\d+.-]*:\/\/)?[^/]*@/i, "$1").replace(/[?#].*$/, "");

export const connectionTooltip = (conn: Connection) =>
  [conn.name, CONNECTION_TYPE_LABELS[conn.type], publicUrl(conn.url ?? "")].filter(Boolean).join("\n");

export function openConnection({ tunnels }: Explorer, conn: Connection) {
  tunnels.ensure(conn);
  openConnectionTab(conn);
}

function refreshConnection({ notes }: Explorer, conn: Connection) {
  if (conn.type === "zeppelin") void notes.refresh(conn);
  else invalidateConnection(conn.id);
}

export const refreshItem = (explorer: Explorer, conn: Connection): MenuItem =>
  ({ label: "Refresh", icon: RefreshCw, onClick: () => refreshConnection(explorer, conn) });

/** The last items of the menu of a row below a connection. */
export const commonItems = (explorer: Explorer, conn: Connection): MenuItem[] =>
  [refreshItem(explorer, conn), SEPARATOR, searchItem];
