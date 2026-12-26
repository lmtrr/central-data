import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import ChevronsDownUp from "lucide-solid/icons/chevrons-down-up";
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down";
import CopyIcon from "lucide-solid/icons/copy";
import CopyPlus from "lucide-solid/icons/copy-plus";
import ExternalLink from "lucide-solid/icons/external-link";
import FilePlus from "lucide-solid/icons/file-plus";
import FolderInput from "lucide-solid/icons/folder-input";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Pencil from "lucide-solid/icons/pencil";
import PencilLine from "lucide-solid/icons/pencil-line";
import PlugZap from "lucide-solid/icons/plug-zap";
import Plus from "lucide-solid/icons/plus";
import Power from "lucide-solid/icons/power";
import Trash from "lucide-solid/icons/trash";
import Upload from "lucide-solid/icons/upload";
import { copyOrReport } from "../../clipboard";
import { fullAddress, trimmedUrl } from "../../connections/address";
import { groupPath, isInsideGroup, SORT_MODES, type ConnectionGroup } from "../../connections/groups";
import { checkConnection, checkConnections } from "../../connections/status";
import type { Connection } from "../../connections/types";
import { pickAndUpload } from "../../dragdrop";
import { openLink } from "../../links";
import { openLocalFile } from "../../openFile";
import { compareNames } from "../../sortOrder";
import { moveConnection, moveGroup } from "../../connections/changes";
import { setSetting, state } from "../../store";
import type { MenuItem } from "../PopupMenu";
import type { ConnectionActions } from "./connectionActions";
import { openConnection, refreshItem, searchItem, SEPARATOR, type Explorer } from "./explorer";
import { connectionsIn, groupKey, groupOf, parentOf, sortMode } from "./groupTree";
import { createNote, ROOT_FOLDER } from "./newNote";

/** Opens the list of connection types at a place in the window. */
export type OpenAddMenu = (x: number, y: number, groupId?: string) => void;

export type ConnectionMenus = ReturnType<typeof connectionMenus>;

interface Options {
  explorer: Explorer;
  actions: ConnectionActions;
  openAddMenu: OpenAddMenu;
  onEdit: (conn: Connection) => void;
}

function targetItems(current: string | null, move: (target: string | null) => void, movedGroup?: string): MenuItem[] {
  const targets = state.groups
    .filter((g) => movedGroup === undefined || !isInsideGroup(state.groups, g.id, movedGroup))
    .map((g) => ({ id: g.id, path: groupPath(state.groups, g.id) }))
    .sort((a, b) => compareNames(a.path, b.path));
  return [
    { label: "Top Level", checked: current === null, onClick: () => move(null) },
    ...targets.map((t) => ({ label: t.path, checked: current === t.id, onClick: () => move(t.id) })),
  ];
}

/** The menus of the empty space, of a group and of a connection. */
export function connectionMenus({ explorer, actions, openAddMenu, onEdit }: Options) {
  const treeItems = (x: number, y: number): MenuItem[] => [
    { label: "New Connection…", icon: Plus, onClick: () => openAddMenu(x, y) },
    { label: "New Group", icon: FolderPlus, accelerator: "Shift+CmdOrCtrl+N", onClick: () => actions.newGroup(null) },
    SEPARATOR,
    {
      label: "Sort By",
      icon: ArrowUpDown,
      submenu: SORT_MODES.map((m) => ({
        label: m.label,
        checked: sortMode() === m.value,
        onClick: () => setSetting("connectionSort", m.value),
      })),
    },
    { label: "Expand All", icon: ChevronsUpDown, onClick: () => actions.setAllOpen(true) },
    { label: "Collapse All", icon: ChevronsDownUp, onClick: () => actions.setAllOpen(false) },
    SEPARATOR,
    {
      label: "Test All Connections",
      icon: PlugZap,
      disabled: !state.connections.some((c) => c.enabled !== false),
      onClick: () => void checkConnections(state.connections.map((c) => c.id)),
    },
    { label: "Open File…", icon: FolderOpen, onClick: () => void openLocalFile() },
  ];

  const groupItems = (group: ConnectionGroup, x: number, y: number): MenuItem[] => [
    { label: "New Connection…", icon: Plus, onClick: () => openAddMenu(x, y, group.id) },
    { label: "New Group", icon: FolderPlus, onClick: () => actions.newGroup(group.id) },
    SEPARATOR,
    { label: "Rename", icon: PencilLine, accelerator: "Enter", onClick: () => actions.startRename(groupKey(group.id)) },
    {
      label: "Move to",
      icon: FolderInput,
      submenu: targetItems(parentOf(group), (target) => void moveGroup(group.id, target), group.id),
    },
    SEPARATOR,
    {
      label: "Test Connections",
      icon: PlugZap,
      disabled: connectionsIn(group.id).length === 0,
      onClick: () => void checkConnections(connectionsIn(group.id).map((c) => c.id)),
    },
    SEPARATOR,
    { label: "Remove Group…", icon: Trash, danger: true, accelerator: "CmdOrCtrl+Backspace", onClick: () => void actions.removeGroup(group) },
    SEPARATOR,
    searchItem,
  ];

  const noteItems = (conn: Connection): MenuItem[] => [
    { label: "New Note…", icon: FilePlus, onClick: () => void createNote(explorer.notes, conn, ROOT_FOLDER) },
    { label: "Upload from Disk…", icon: Upload, onClick: () => void pickAndUpload({ kind: "zeppelin", connId: conn.id, path: "" }) },
  ];

  const connectionItems = (conn: Connection): MenuItem[] => {
    const isEnabled = conn.enabled !== false;
    return [
      { label: "Open", icon: FolderOpen, accelerator: "CmdOrCtrl+O", onClick: () => openConnection(explorer, conn) },
      { label: "Open in Browser", icon: ExternalLink, disabled: !conn.url, onClick: () => void openLink(trimmedUrl(conn)) },
      SEPARATOR,
      { label: "Rename", icon: PencilLine, accelerator: "Enter", onClick: () => actions.startRename(conn.id) },
      { label: "Edit Connection…", icon: Pencil, onClick: () => onEdit(conn) },
      { label: "Duplicate", icon: CopyPlus, accelerator: "CmdOrCtrl+D", onClick: () => actions.duplicate(conn) },
      {
        label: "Move to",
        icon: FolderInput,
        submenu: [
          ...targetItems(groupOf(conn), (target) => moveConnection(conn.id, target)),
          SEPARATOR,
          { label: "New Group", icon: FolderPlus, onClick: () => actions.moveToNewGroup(conn) },
        ],
      },
      SEPARATOR,
      {
        label: "Copy",
        icon: CopyIcon,
        submenu: [
          { label: "Name", onClick: () => copyOrReport(conn.name) },
          { label: "Address", disabled: !fullAddress(conn), onClick: () => copyOrReport(fullAddress(conn)) },
          { label: "Connection ID", onClick: () => copyOrReport(conn.id) },
        ],
      },
      { label: isEnabled ? "Disable Connection" : "Enable Connection", icon: Power, onClick: () => actions.setEnabled(conn, !isEnabled) },
      SEPARATOR,
      ...(conn.type === "zeppelin" ? noteItems(conn) : []),
      { label: "Test Connection", icon: PlugZap, onClick: () => void checkConnection(conn.id) },
      refreshItem(explorer, conn),
      SEPARATOR,
      { label: "Remove…", icon: Trash, danger: true, accelerator: "CmdOrCtrl+Backspace", onClick: () => void actions.remove(conn) },
      SEPARATOR,
      searchItem,
    ];
  };

  return { treeItems, groupItems, connectionItems };
}
