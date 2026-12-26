import type { ConnectionType } from "./connections/types";

type TabKind = "connection" | "file" | "settings" | "note";

export interface OpenTab {
  key: string;
  kind: TabKind;
  title: string;
  connectionType?: ConnectionType;
  filePath?: string;
  connectionId?: string;
  noteId?: string;
}

export const SETTINGS_TAB_KEY = "settings";
export const connectionTabKey = (id: string) => `conn:${id}`;

export const isFilled = (value: unknown) => typeof value === "string" && value.trim() !== "";

export const hasNoteFields = (tab: OpenTab) => isFilled(tab.noteId) && tab.key === `note:${tab.connectionId}:${tab.noteId}`;
