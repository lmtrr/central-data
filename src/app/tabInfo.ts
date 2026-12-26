import type { OpenTab } from "../openTab";
import { connectionById } from "../store";
import type { Connection } from "../connections/types";

export function tabConnection(tab: OpenTab): Connection | undefined {
  if (tab.kind === "note") return connectionById(tab.connectionId ?? "");
  if (tab.kind === "connection") return connectionById(tab.key.slice(5));
}

export function tabTooltip(tab: OpenTab): string {
  const place = tab.kind === "note" ? tabConnection(tab)?.name : tab.filePath;
  return place ? `${tab.title}\n${place}` : tab.title;
}
