import { Dynamic } from "solid-js/web";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import Import from "lucide-solid/icons/import";
import Keyboard from "lucide-solid/icons/keyboard";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import SettingsIcon from "lucide-solid/icons/settings";
import Upload from "lucide-solid/icons/upload";
import X from "lucide-solid/icons/x";
import { requestAddConnection } from "../../addConnection";
import { runExport, runImport } from "../../connections/transferActions";
import { CONNECTION_TYPE_LABELS, type Connection } from "../../connections/types";
import { itemIcon } from "../../fileIcons";
import { openLocalFile } from "../../openFile";
import { folderLabel, pinnedFolders } from "../../pinnedFolders";
import { recentConnections } from "../../recentItems";
import { requestRefresh } from "../../refresh";
import { toggleSidebar } from "../../sidebar";
import { connectionTabKey, SETTINGS_TAB_KEY, type OpenTab } from "../../openTab";
import { state } from "../../store";
import { activateTab, closeTab, openConnectionTab, openSettingsTab, openTab, reopenTab } from "../../tabs";
import { openFolder } from "../../viewRequests";
import { parentPath } from "../../views/fileSystemChanges";
import { showShortcuts } from "../ShortcutsDialog";
import { cachedItems, closedRecentItems } from "./cachedItems";
import { ICON_SIZE, typeIcon, type PaletteItem } from "./item";
import { applicationIdItems, fullTableNameItems, linkedItems, storageItems } from "./linkedItems";
import { rankItems } from "./rank";

function pinnedFolderItems(conn: Connection): PaletteItem[] {
  if (conn.enabled === false) return [];
  return pinnedFolders(conn.id).map((folder) => ({
    label: folderLabel(folder),
    hint: `Pinned folder · ${folder} · ${conn.name}`,
    icon: () => <Folder size={ICON_SIZE} />,
    run: () => openFolder(conn, folder),
  }));
}

function connectionItem(conn: Connection): PaletteItem {
  return {
    label: conn.name,
    hint: CONNECTION_TYPE_LABELS[conn.type],
    icon: typeIcon(conn.type),
    tabKey: connectionTabKey(conn.id),
    run: () => openConnectionTab(conn),
  };
}

function tabItem(tab: OpenTab): PaletteItem {
  return {
    label: tab.title,
    hint: "Open tab",
    icon: tab.kind === "settings" ? () => <SettingsIcon size={ICON_SIZE} /> : typeIcon(tab.connectionType),
    run: () => activateTab(tab.key),
  };
}

function recentFileItems(): PaletteItem[] {
  return closedRecentItems().filter((item) => item.kind === "file").map((file) => ({
    label: file.title,
    hint: `File · ${parentPath(file.filePath!)}`,
    icon: () => <Dynamic component={itemIcon(file.title, false)} size={ICON_SIZE} />,
    run: () => openTab(file),
  }));
}

function command(label: string, Icon: typeof Plus, run: () => void, shortcut?: string): PaletteItem {
  return { label, hint: "Command", icon: () => <Icon size={ICON_SIZE} />, run, shortcut };
}

const COMMANDS: PaletteItem[] = [
  command("Add connection", Plus, () => requestAddConnection()),
  command("Open file", FolderOpen, () => void openLocalFile()),
  command("Import connections", Import, () => void runImport()),
  command("Export connections", Upload, () => void runExport()),
  command("Toggle sidebar", PanelLeft, toggleSidebar, "⌘B"),
  command("Refresh", RefreshCw, () => { if (state.activeTab) requestRefresh(state.activeTab); }, "⌘R"),
  command("Close tab", X, () => { if (state.activeTab) closeTab(state.activeTab); }, "⌘W"),
  command("Reopen closed tab", RotateCcw, reopenTab, "⇧⌘T"),
  { ...command("Settings", SettingsIcon, openSettingsTab, "⌘,"), tabKey: SETTINGS_TAB_KEY },
  command("Keyboard shortcuts", Keyboard, showShortcuts, "⌘/"),
];

interface PaletteSection {
  title?: string;
  items: PaletteItem[];
}

const MAX_RESULTS = 50;

function startSections(): PaletteSection[] {
  const openKeys = new Set(state.tabs.map((tab) => tab.key));
  const connections = [...new Set([...recentConnections(), ...state.connections])]
    .filter((conn) => !openKeys.has(connectionTabKey(conn.id)));
  return [
    { title: "Open tabs", items: state.tabs.map(tabItem) },
    { title: "Connections", items: connections.map(connectionItem) },
    { title: "Commands", items: COMMANDS },
  ].filter((section) => section.items.length > 0);
}

function searchResults(query: string): PaletteItem[] {
  const text = query.trim();
  const linked = [...storageItems(text), ...linkedItems(text)];
  if (linked.length > 0) return linked;
  const cached = state.connections.flatMap(cachedItems);
  const connections = state.connections.map(connectionItem);
  const shownTabs = new Set([...cached, ...connections, ...COMMANDS].map((item) => item.tabKey));
  const all = [
    ...connections,
    ...state.tabs.filter((tab) => !shownTabs.has(tab.key)).map(tabItem),
    ...COMMANDS,
    ...recentFileItems(),
    ...state.connections.flatMap(pinnedFolderItems),
    ...cached,
  ];
  return [...rankItems(all, query).slice(0, MAX_RESULTS), ...applicationIdItems(text), ...fullTableNameItems(text)];
}

export function paletteSections(query: string): PaletteSection[] {
  if (query.trim() === "") return startSections();
  return [{ items: searchResults(query) }];
}
