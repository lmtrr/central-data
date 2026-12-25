import type { JSX } from "solid-js";
import type { Connection, ConnectionType } from "../../connections/types";
import { openConnectionTab } from "../../tabs";
import { requestAppSelection, requestTableSelection } from "../../viewRequests";
import { queryClient } from "../../views/spark/query";
import TypeIcon from "../TypeIcon";

export interface PaletteItem {
  label: string;
  hint: string;
  icon: () => JSX.Element;
  shortcut?: string;
  /** The tab that the item opens. An open tab with this key is not a second result. */
  tabKey?: string;
  run: () => void;
}

export const ICON_SIZE = 14;

export const typeIcon = (type?: ConnectionType) => () => <TypeIcon type={type} />;

/** The cache has one entry for each set of filters of a list. */
export function cachedData<T>(conn: Connection, method: string): T[] {
  return queryClient.getQueriesData<T>({ queryKey: [conn.id, method] }).flatMap(([, data]) => data ?? []);
}

export function openWithSelection(conn: Connection, id: string): void {
  requestAppSelection(conn.id, id);
  openConnectionTab(conn);
}

export function openTable(conn: Connection, database: string, table: string): void {
  requestTableSelection(conn.id, database, table);
  openConnectionTab(conn);
}
