import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import Plus from "lucide-solid/icons/plus";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FileIcon from "lucide-solid/icons/file";
import ExternalLink from "lucide-solid/icons/external-link";
import Pencil from "lucide-solid/icons/pencil";
import PencilLine from "lucide-solid/icons/pencil-line";
import CopyIcon from "lucide-solid/icons/copy";
import Power from "lucide-solid/icons/power";
import PlugZap from "lucide-solid/icons/plug-zap";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Trash from "lucide-solid/icons/trash";
import SearchIcon from "lucide-solid/icons/search";
import FilePlus from "lucide-solid/icons/file-plus";
import Hash from "lucide-solid/icons/hash";
import Upload from "lucide-solid/icons/upload";
import Download from "lucide-solid/icons/download";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Cloud from "lucide-solid/icons/cloud";
import FolderLock from "lucide-solid/icons/folder-lock";
import House from "lucide-solid/icons/house";
import FolderInput from "lucide-solid/icons/folder-input";
import CopyPlus from "lucide-solid/icons/copy-plus";
import ChevronsDownUp from "lucide-solid/icons/chevrons-down-up";
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down";
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import { NOTES_CHANGED_EVENT, pickAndUpload } from "../dragdrop";
import { dragOut } from "../dragout";
import { s3Defaults } from "../connections/s3Providers";
import { accountsToDelete, allAccounts } from "../connections/secrets";
import { openLocalFile } from "../openFile";
import { openLink } from "../links";
import { OPEN_CONNECTION_MENU_EVENT } from "../addConnection";
import { setPaletteOpen } from "./CommandPalette";
import BrandIcon, { hasBrand } from "./BrandIcon";
import type { Connection, ConnectionType } from "../connections/types";
import { testConnection } from "../connections/test";
import {
  addGroup, connectionById, connectionLoads, duplicateConnection, moveConnection, moveGroup, openConnectionTab, removeConnection, removeGroup,
  renameConnection, renameGroup, requestAppSelection, setSetting, setting, sidebarMode, state, upsertConnection,
} from "../store";
import {
  childConnections, childGroups, containerOf, groupPath, isInsideGroup, numberedName, SORT_MODES,
  type ConnectionGroup, type SortMode,
} from "../connections/groups";
import RenameInput from "./RenameInput";
import { createTreeDrag, type DragItem } from "./treeDrag";
import { callSidecar } from "../sidecar";
import { connExtras, tunnelTarget } from "../connections/params";
import { APPS_STALE_MS, cachedQuery, invalidateConnection, queryClient, sparkUiUrl } from "../views/spark/query";
import { notesTree, type NoteNode } from "../zeppelin/helpers";
import { noteListQuery, openNote } from "../zeppelin/noteList";
import { appStatus, formatTime, latestAttempt, sortApps, type SparkApplication } from "../format";
import { treeIndent } from "../tree";
import ConnectionDialog from "./ConnectionDialog";
import StatusIcon from "./StatusIcon";
import AddConnectionMenu from "./AddConnectionMenu";
import { type MenuItem } from "./PopupMenu";
import { copyText, openContextMenu } from "../contextmenu";
import { reportError, reportSuccess, runTask } from "../status";
import { confirmDialog, promptDialog } from "../dialogs";
import { isDropKind } from "../dragdrop";

const NEW_GROUP_NAME = "New Group";
const GROUP_KEY_PREFIX = "group:";
const groupKey = (id: string) => `${GROUP_KEY_PREFIX}${id}`;
const noteFolderKey = (connId: string, path: string) => `notes:${connId}:${path}`;
const indentStyle = (depth: number) =>
  (depth === 0 ? undefined : { "padding-left": `calc(${treeIndent(depth)}px + var(--s-2))` });

const [connStatus, setConnStatus] = createSignal<Record<string, "unknown" | "ok" | "err">>({});
const [connErr, setConnErr] = createSignal<Record<string, string>>({});

export function refreshConnectionStatus(id: string): void {
  const conn = connectionById(id);
  if (!conn || conn.enabled === false) return;
  void testConnection(conn)
    .then((r) => { setConnStatus((s) => ({ ...s, [id]: "ok" })); setConnErr((e) => { const n = { ...e }; delete n[id]; return n; }); reportSuccess(r.text); })
    .catch((e) => { setConnStatus((s) => ({ ...s, [id]: "err" })); setConnErr((er) => ({ ...er, [id]: String(e) })); reportError(e); });
}

const TYPE_ICONS: Partial<Record<ConnectionType, typeof FileIcon>> = { sftp: FolderLock, local: House, azure: Cloud };

function TypeIcon(props: { type?: ConnectionType }) {
  return (
    <Show
      when={props.type && hasBrand(props.type) && props.type}
      fallback={<Dynamic component={(props.type && TYPE_ICONS[props.type]) ?? FileIcon} size={14} />}
    >
      {(type) => <BrandIcon type={type()} />}
    </Show>
  );
}

export { TypeIcon };

// The tree does not know the home folder of an SFTP server, so a file has no destination there.
const dropKindInTree = (type: ConnectionType) => (isDropKind(type) && type !== "sftp" ? type : undefined);

export default function ToolWindow() {
  const [dialog, setDialog] = createSignal<"closed" | Connection>("closed");
  const [dialogIsNew, setDialogIsNew] = createSignal(false);
  const [addMenu, setAddMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [notes, setNotes] = createSignal<Record<string, NoteNode[]>>({});
  const expanded = () => setting<Record<string, boolean>>("treeExpanded", {});
  const setExpandedEntry = (key: string, v: boolean) =>
    setSetting("treeExpanded", { ...expanded(), [key]: v });
  const [selected, setSelected] = createSignal<string | null>(null);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const sortMode = () => setting<SortMode>("connectionSort", "added");
  let addIntoGroup: string | undefined;

  function openAddMenu(x: number, y: number, groupId?: string) {
    addIntoGroup = groupId;
    setAddMenu({ x, y });
  }
  const [filter, setFilter] = createSignal("");
  const [tunnelInfo, setTunnelInfo] = createSignal<Record<string, string>>({});

  let addBtn: HTMLButtonElement | undefined;
  // A click from the keyboard has no mouse position.
  function openAddMenuBelow(button?: HTMLElement) {
    const r = button?.getBoundingClientRect();
    openAddMenu(r ? r.left : 40, r ? r.bottom + 6 : 40);
  }
  const openDialog = () => openAddMenuBelow(addBtn);
  onMount(() => window.addEventListener(OPEN_CONNECTION_MENU_EVENT, openDialog));
  onCleanup(() => window.removeEventListener(OPEN_CONNECTION_MENU_EVENT, openDialog));

  const onNotesChanged = (e: Event) => {
    const conn = connectionById((e as CustomEvent<string>).detail);
    if (conn) void refreshNotes(conn);
  };
  onMount(() => window.addEventListener(NOTES_CHANGED_EVENT, onNotesChanged));
  onCleanup(() => window.removeEventListener(NOTES_CHANGED_EVENT, onNotesChanged));

  const parentFolder = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

  // The webview drag is stopped. A native drag of a promised file takes its place.
  function dragNote(event: DragEvent, conn: Connection, node: NoteNode) {
    event.preventDefault();
    const note = node.note;
    if (!note) return;
    dragOut({
      name: `${node.name}.zpln`,
      method: "zeppelin.note.export",
      params: { url: conn.url, ...connExtras(conn), noteId: note.id },
      connectionId: conn.id,
    });
  }

  async function saveNote(conn: Connection, node: NoteNode) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dest = await save({ defaultPath: `${node.name}.zpln` });
      if (!dest) return;
      await runTask(`Exporting "${node.name}"…`, () => callSidecar("zeppelin.note.export",
        { url: conn.url, ...connExtras(conn), noteId: node.note!.id, dest }, conn.id));
      reportSuccess(`Saved the note to ${dest}`);
    } catch (e) {
      reportError(e);
    }
  }

  function openDialogFor(menuId: string) {
    const defaults = s3Defaults(menuId);
    setDialogIsNew(true);
    setDialog({
      id: crypto.randomUUID(),
      name: "",
      ...defaults,
      enabled: true,
      ...(addIntoGroup ? { groupId: addIntoGroup } : {}),
      ...(defaults.type === "zeppelin" ? { zeppelinAnonymous: true, zeppelinNotify: true, zeppelinNotifySec: 60 } : {}),
    });
  }

  function ensureTunnel(conn: Connection) {
    if (conn.enabled === false || !conn.tunnel) return;
    const hp = tunnelTarget(conn);
    if (!hp) return;
    void invoke<number>("tunnel_open", {
      connectionId: conn.id,
      sshHost: conn.tunnel.sshHost,
      remoteHost: hp.host,
      remotePort: hp.port,
    })
      .then(() => setTunnelInfo((t) => ({ ...t, [conn.id]: conn.tunnel!.sshHost })))
      .catch((e) => reportError(`SSH tunnel: ${String(e)}`));
  }

  function openConnection(conn: Connection) {
    ensureTunnel(conn);
    openConnectionTab(conn);
  }

  const testAll = () => state.connections.forEach((c) => refreshConnectionStatus(c.id));

  async function confirmRemove(conn: Connection) {
    const confirmed = await confirmDialog({
      title: `Remove "${conn.name}"?`,
      message: "The connection and its saved passwords are removed from this Mac.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!confirmed) return;
    for (const account of accountsToDelete(conn)) {
      void invoke("secret_delete", { connectionId: account }).catch((e) =>
        reportError(`The password of "${conn.name}" is still in the keychain: ${String(e)}`));
    }
    closeTunnelFor(conn.id);
    removeConnection(conn.id);
  }

  const SEPARATOR: MenuItem = { label: "", separator: true };
  const trimmedUrl = (conn: Connection) => (conn.url ?? "").replace(/\/+$/, "");
  const commonItems = (conn: Connection): MenuItem[] => [
    { label: "Refresh", icon: RefreshCw, onClick: () => refreshConnection(conn) },
    SEPARATOR,
    { label: "Search…", icon: SearchIcon, accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen("search") },
  ];

  function refreshConnection(conn: Connection) {
    if (conn.type === "zeppelin") void refreshNotes(conn);
    else invalidateConnection(conn.id);
  }

  function setEnabled(conn: Connection, enabled: boolean) {
    if (!enabled) closeTunnelFor(conn.id);
    upsertConnection({ ...conn, enabled });
    if (enabled && conn.type === "zeppelin") void loadNotes({ ...conn, enabled });
  }

  const containerOfConn = (conn: Connection) => containerOf(conn, state.groups);
  const groupParent = (group: ConnectionGroup) => state.groups.find((g) => g.id === group.parentId)?.id ?? null;
  const connectionsIn = (groupId: string) => state.connections.filter((c) => {
    const container = containerOfConn(c);
    return container !== null && isInsideGroup(state.groups, container, groupId);
  });
  const isGroupOpen = (id: string) => filter() !== "" || expanded()[groupKey(id)] === true;
  const toggleGroup = (id: string) => setExpandedEntry(groupKey(id), !expanded()[groupKey(id)]);

  function focusRowOf(key: string) {
    queueMicrotask(() => document.querySelector<HTMLElement>(`.tree-item[data-key="${key}"]`)?.focus());
  }

  // As a new folder in Finder: the group gets a default name, and the name is ready for a change.
  function newGroup(parentId: string | null): string {
    const id = addGroup(numberedName(NEW_GROUP_NAME, state.groups.map((g) => g.name)), parentId ?? undefined);
    if (parentId) setExpandedEntry(groupKey(parentId), true);
    setSelected(groupKey(id));
    setRenaming(groupKey(id));
    return id;
  }

  function finishRename(key: string, name?: string) {
    setRenaming(null);
    if (name !== undefined && key.startsWith(GROUP_KEY_PREFIX)) renameGroup(key.slice(GROUP_KEY_PREFIX.length), name);
    else if (name !== undefined) renameConnection(key, name);
    focusRowOf(key);
  }

  function moveToNewGroup(conn: Connection) {
    const id = newGroup(containerOfConn(conn));
    moveConnection(conn.id, id);
    setExpandedEntry(groupKey(id), true);
  }

  function duplicate(conn: Connection) {
    const copy = duplicateConnection(conn.id);
    if (!copy) return;
    const targets = allAccounts(copy.id);
    allAccounts(conn.id).forEach((from, i) => {
      void invoke("secret_copy", { from, to: targets[i] }).catch(reportError);
    });
    setSelected(copy.id);
  }

  async function confirmRemoveGroup(group: ConnectionGroup) {
    const confirmed = await confirmDialog({
      title: `Remove the group "${group.name}"?`,
      message: "The connections and the groups in it stay. They move one level up.",
      confirmLabel: "Remove Group",
    });
    if (confirmed) removeGroup(group.id);
  }

  function setAllExpanded(open: boolean) {
    const groups = Object.fromEntries(state.groups.map((g) => [groupKey(g.id), open]));
    // An open connection loads its content, so "Expand All" opens only the groups.
    const connections = open ? {} : Object.fromEntries(state.connections.map((c) => [c.id, false]));
    setSetting("treeExpanded", { ...expanded(), ...groups, ...connections });
  }

  function isValidDropTarget(item: DragItem, target: string | null): boolean {
    if (item.kind === "conn") {
      const conn = connectionById(item.id);
      return conn !== undefined && containerOfConn(conn) !== target;
    }
    const group = state.groups.find((g) => g.id === item.id);
    if (!group || groupParent(group) === target) return false;
    return target === null || !isInsideGroup(state.groups, target, item.id);
  }

  function dropInto(item: DragItem, target: string | null) {
    if (item.kind === "conn") moveConnection(item.id, target);
    else moveGroup(item.id, target);
    if (target !== null) setExpandedEntry(groupKey(target), true);
  }

  const treeDrag = createTreeDrag({
    isValidTarget: isValidDropTarget,
    onDrop: dropInto,
    onRestOnGroup: (groupId) => setExpandedEntry(groupKey(groupId), true),
  });

  function moveMenu(current: string | null, move: (target: string | null) => void, movedGroup?: string): MenuItem[] {
    const targets = state.groups
      .filter((g) => movedGroup === undefined || !isInsideGroup(state.groups, g.id, movedGroup))
      .map((g) => ({ id: g.id, path: groupPath(state.groups, g.id) }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return [
      { label: "Top Level", checked: current === null, onClick: () => move(null) },
      ...targets.map((t) => ({ label: t.path, checked: current === t.id, onClick: () => move(t.id) })),
    ];
  }

  function treeMenuItems(x: number, y: number): MenuItem[] {
    return [
      { label: "New Connection…", icon: Plus, onClick: () => openAddMenu(x, y) },
      { label: "New Group", icon: FolderPlus, accelerator: "Shift+CmdOrCtrl+N", onClick: () => newGroup(null) },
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
      { label: "Expand All", icon: ChevronsUpDown, onClick: () => setAllExpanded(true) },
      { label: "Collapse All", icon: ChevronsDownUp, onClick: () => setAllExpanded(false) },
      SEPARATOR,
      { label: "Test All Connections", icon: PlugZap, onClick: testAll },
      { label: "Open File…", icon: FolderOpen, onClick: () => void openLocalFile() },
    ];
  }

  function groupMenuItems(group: ConnectionGroup, x: number, y: number): MenuItem[] {
    return [
      { label: "New Connection…", icon: Plus, onClick: () => openAddMenu(x, y, group.id) },
      { label: "New Group", icon: FolderPlus, onClick: () => newGroup(group.id) },
      SEPARATOR,
      { label: "Rename", icon: PencilLine, accelerator: "Enter", onClick: () => setRenaming(groupKey(group.id)) },
      {
        label: "Move to",
        icon: FolderInput,
        submenu: moveMenu(groupParent(group), (target) => void moveGroup(group.id, target), group.id),
      },
      SEPARATOR,
      {
        label: "Test Connections",
        icon: PlugZap,
        disabled: connectionsIn(group.id).length === 0,
        onClick: () => connectionsIn(group.id).forEach((c) => refreshConnectionStatus(c.id)),
      },
      SEPARATOR,
      { label: "Remove Group…", icon: Trash, danger: true, accelerator: "CmdOrCtrl+Backspace", onClick: () => void confirmRemoveGroup(group) },
      SEPARATOR,
      { label: "Search…", icon: SearchIcon, accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen("search") },
    ];
  }

  function menuItems(conn: Connection): MenuItem[] {
    const enabled = conn.enabled !== false;
    const rootFolder: NoteNode = { name: "", path: "", children: [] };
    return [
      { label: "Open", icon: FolderOpen, accelerator: "CmdOrCtrl+O", onClick: () => openConnection(conn) },
      { label: "Open in Browser", icon: ExternalLink, disabled: !conn.url, onClick: () => void openLink(trimmedUrl(conn)) },
      SEPARATOR,
      { label: "Rename", icon: PencilLine, accelerator: "Enter", onClick: () => setRenaming(conn.id) },
      { label: "Edit Connection…", icon: Pencil, onClick: () => { setDialogIsNew(false); setDialog(conn); } },
      { label: "Duplicate", icon: CopyPlus, accelerator: "CmdOrCtrl+D", onClick: () => duplicate(conn) },
      {
        label: "Move to",
        icon: FolderInput,
        submenu: [
          ...moveMenu(containerOfConn(conn), (target) => moveConnection(conn.id, target)),
          SEPARATOR,
          { label: "New Group…", icon: FolderPlus, onClick: () => moveToNewGroup(conn) },
        ],
      },
      SEPARATOR,
      {
        label: "Copy",
        icon: CopyIcon,
        submenu: [
          { label: "Name", onClick: () => void copyText(conn.name) },
          { label: "URL", disabled: !conn.url, onClick: () => void copyText(conn.url ?? "") },
          { label: "Connection ID", onClick: () => void copyText(conn.id) },
        ],
      },
      { label: enabled ? "Disable Connection" : "Enable Connection", icon: Power, onClick: () => setEnabled(conn, !enabled) },
      SEPARATOR,
      ...(conn.type === "zeppelin"
        ? [
          { label: "New Note…", icon: FilePlus, onClick: () => void newNoteHere(conn, rootFolder) },
          { label: "Upload from Disk…", icon: Upload, onClick: () => void pickAndUpload({ kind: "zeppelin", connId: conn.id, path: "" }) },
        ]
        : []),
      { label: "Test Connection", icon: PlugZap, onClick: () => refreshConnectionStatus(conn.id) },
      ...commonItems(conn).slice(0, 2),
      { label: "Remove…", icon: Trash, danger: true, accelerator: "CmdOrCtrl+Backspace", onClick: () => void confirmRemove(conn) },
      ...commonItems(conn).slice(1),
    ];
  }

  // The keys of Finder for the rows of the tree.
  function rowAction(e: KeyboardEvent, row: HTMLElement): boolean {
    const command = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const conn = row.dataset.kind === "conn" ? connectionById(row.dataset.id ?? "") : undefined;
    const group = row.dataset.kind === "group" ? state.groups.find((g) => g.id === row.dataset.id) : undefined;
    if (command && e.shiftKey && key === "n") { newGroup(group?.id ?? (conn ? containerOfConn(conn) : null)); return true; }
    if (command && (key === "o" || key === "arrowdown")) return openRow(row, conn, group);
    if (command && key === "backspace" && conn) { void confirmRemove(conn); return true; }
    if (command && key === "backspace" && group) { void confirmRemoveGroup(group); return true; }
    if (command && key === "d" && conn) { duplicate(conn); return true; }
    if (command) return false;
    if (key === "arrowdown") return focusNeighbor(row, 1);
    if (key === "arrowup") return focusNeighbor(row, -1);
    if (key === "arrowright") return setRowOpen(row, true) || focusNeighbor(row, 1);
    if (key === "arrowleft") return setRowOpen(row, false) || focusParent(row);
    if (key !== "enter" && key !== "f2") return false;
    if (conn || group) { setRenaming(row.dataset.key ?? null); return true; }
    return openRow(row, conn, group);
  }

  function openRow(row: HTMLElement, conn?: Connection, group?: ConnectionGroup): boolean {
    if (conn) openConnection(conn);
    else if (group) toggleGroup(group.id);
    else if (row.dataset.kind === "note") row.click();
    else row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    return true;
  }

  const rowsOf = (row: HTMLElement) =>
    Array.from(row.closest(".tree")?.querySelectorAll<HTMLElement>(".tree-item[tabindex]") ?? []);

  function focusNeighbor(row: HTMLElement, step: 1 | -1): boolean {
    const rows = rowsOf(row);
    rows[rows.indexOf(row) + step]?.focus();
    return true;
  }

  function focusParent(row: HTMLElement): boolean {
    const rows = rowsOf(row);
    const depth = Number(row.dataset.depth ?? 0);
    const above = rows.slice(0, rows.indexOf(row)).reverse();
    above.find((r) => Number(r.dataset.depth ?? 0) < depth)?.focus();
    return true;
  }

  // The result is false when the row has no content or is in that state already.
  function setRowOpen(row: HTMLElement, open: boolean): boolean {
    const state = row.getAttribute("aria-expanded");
    if (state === null || state === String(open)) return false;
    const toggle = row.dataset.kind === "note" ? row : row.querySelector<HTMLElement>(".tree-chev");
    toggle?.click();
    return true;
  }

  function onTreeKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("input, button")) return;
    const row = target.closest<HTMLElement>(".tree-item");
    if (row && rowAction(e, row)) e.preventDefault();
  }

  function RowName(props: { rowKey: string; name: string }) {
    return (
      <Show when={renaming() === props.rowKey} fallback={<span class="name">{props.name}</span>}>
        <RenameInput
          name={props.name}
          onCommit={(name) => finishRename(props.rowKey, name)}
          onCancel={() => finishRename(props.rowKey)}
        />
      </Show>
    );
  }

  function appMenuItems(conn: Connection, app: SparkApplication): MenuItem[] {
    return [
      { label: "Open", icon: FolderOpen, onClick: () => { requestAppSelection(conn.id, app.id); openConnection(conn); } },
      { label: "Open in Spark UI", icon: ExternalLink, onClick: () => void openLink(sparkUiUrl(conn, app)) },
      SEPARATOR,
      { label: "Copy Application ID", icon: Hash, onClick: () => void copyText(app.id) },
      SEPARATOR,
      ...commonItems(conn),
    ];
  }

  const editTarget = () => (typeof dialog() === "object" ? (dialog() as Connection) : undefined);

  function closeTunnelFor(id: string) {
    void invoke("tunnel_close", { connectionId: id }).catch(() => {});
    setTunnelInfo((t) => { const n = { ...t }; delete n[id]; return n; });
  }

  async function refreshNotes(conn: Connection) {
    await queryClient.invalidateQueries({ queryKey: noteListQuery(conn).queryKey });
    await loadNotes(conn);
  }

  async function loadNotes(conn: Connection) {
    if (conn.enabled === false) return;
    try {
      const list = await queryClient.fetchQuery(noteListQuery(conn));
      setNotes((n) => ({ ...n, [conn.id]: notesTree(list) }));
    } catch (e) {
      reportError(e);
    }
  }

  function toggleConn(conn: Connection) {
    const next = !expanded()[conn.id];
    setExpandedEntry(conn.id, next);
    if (next && conn.type === "zeppelin" && !notes()[conn.id]) void loadNotes(conn);
  }

  async function newNoteHere(conn: Connection, node: NoteNode) {
    const name = await promptDialog({ title: "New note", placeholder: "Note name", confirmLabel: "Create" });
    if (!name?.trim()) return;
    const path = `${node.path}/${name.trim()}`;
    try {
      await callSidecar("zeppelin.note.create",
        { url: conn.url, ...connExtras(conn), path }, conn.id);
      void refreshNotes(conn);
    } catch (e) {
      reportError(e);
    }
  }

  async function renameNote(conn: Connection, node: NoteNode) {
    const name = await promptDialog({
      title: "Rename note",
      message: "Enter the new path of the note.",
      initialValue: `/${node.path}`,
      confirmLabel: "Rename",
    });
    if (!name?.trim()) return;
    try {
      await callSidecar("zeppelin.note.rename",
        { url: conn.url, ...connExtras(conn), noteId: node.note!.id, path: name.trim() }, conn.id);
      void refreshNotes(conn);
    } catch (e) {
      reportError(e);
    }
  }

  async function deleteNote(conn: Connection, node: NoteNode) {
    const confirmed = await confirmDialog({
      title: `Delete "${node.name}"?`,
      message: "The note is deleted on the Zeppelin server.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await callSidecar("zeppelin.note.delete",
        { url: conn.url, ...connExtras(conn), noteId: node.note!.id }, conn.id);
      void refreshNotes(conn);
    } catch (e) {
      reportError(e);
    }
  }

  function noteMenuItems(conn: Connection, node: NoteNode): MenuItem[] {
    const note = node.note;
    if (!note) {
      return [
        { label: "New Note…", icon: FilePlus, onClick: () => void newNoteHere(conn, node) },
        { label: "Upload from Disk…", icon: Upload, onClick: () => void pickAndUpload({ kind: "zeppelin", connId: conn.id, path: node.path }) },
        { label: "Copy Folder Path", icon: CopyIcon, onClick: () => void copyText(`/${node.path}`) },
        SEPARATOR,
        ...commonItems(conn),
      ];
    }
    return [
      { label: "Open", icon: FolderOpen, onClick: () => openNote(conn, note) },
      { label: "Open in Browser", icon: ExternalLink, onClick: () => void openLink(`${trimmedUrl(conn)}/#/notebook/${note.id}`) },
      SEPARATOR,
      { label: "Rename or Move…", icon: PencilLine, onClick: () => void renameNote(conn, node) },
      { label: "Copy Note Path", icon: CopyIcon, onClick: () => void copyText(`/${node.path}`) },
      { label: "Copy Note ID", icon: Hash, onClick: () => void copyText(note.id) },
      SEPARATOR,
      { label: "Save to Disk…", icon: Download, onClick: () => void saveNote(conn, node) },
      { label: "Delete…", icon: Trash, danger: true, onClick: () => void deleteNote(conn, node) },
      SEPARATOR,
      ...commonItems(conn),
    ];
  }

  function NoteTree(props: { conn: Connection; nodes: NoteNode[]; depth: number }) {
    return (
      <For each={props.nodes}>
        {(node) => (
          <>
            <div
              class="tree-item"
              data-kind="note"
              data-depth={props.depth}
              aria-expanded={node.note ? undefined : isFolderOpen(props.conn, node)}
              tabIndex={0}
              data-drop-kind="zeppelin"
              data-drop-conn={props.conn.id}
              data-drop-path={node.note ? parentFolder(node.path) : node.path}
              data-drop-file={node.note ? "true" : undefined}
              draggable={node.note !== undefined}
              onDragStart={(e) => dragNote(e, props.conn, node)}
              style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}
              onClick={() => (node.note ? openNote(props.conn, node.note) : toggleNoteDir(props.conn, node))}
              onDblClick={() => { if (node.note) openNote(props.conn, node.note); }}
              onContextMenu={(e) => openContextMenu(e, noteMenuItems(props.conn, node))}
            >
              <span class="tree-chev">
                <Show when={!node.note}>
                  {isFolderOpen(props.conn, node) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </Show>
              </span>
              <span class="tree-ic">
                {node.note ? <FileIcon size={16} class="tree-icon" /> : isFolderOpen(props.conn, node) ? <FolderOpen size={16} class="tree-icon" /> : <Folder size={16} class="tree-icon" />}
              </span>
              <span class="name">{node.name}</span>
            </div>
            <Show when={!node.note && isFolderOpen(props.conn, node)}>
              <NoteTree conn={props.conn} nodes={node.children} depth={props.depth + 1} />
            </Show>
          </>
        )}
      </For>
    );
  }

  function SparkAppsTree(props: { conn: Connection; depth: number }) {
    const apps = cachedQuery<SparkApplication[]>(
      () => [props.conn.id, "spark.applications", {}],
      () => callSidecar<SparkApplication[]>("spark.applications", { baseUrl: props.conn.url, ...connExtras(props.conn) }, props.conn.id),
      APPS_STALE_MS,
    );
    const top = () => sortApps(apps.data() ?? []).slice(0, 20);
    const openApp = (app: SparkApplication) => {
      requestAppSelection(props.conn.id, app.id);
      openConnection(props.conn);
    };
    return (
      <>
        <Show when={apps.loading()}>
          <div class="tree-item muted" style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}>
            <span class="tree-chev" /><span class="tree-ic" /><span class="name">Loading…</span>
          </div>
        </Show>
        <Show when={apps.error()}>
          <div class="tree-item error" style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}>
            <span class="tree-chev" /><span class="tree-ic" />
            <span class="name">Failed to load applications</span>
            <button class="link-button" onClick={(e) => { e.stopPropagation(); apps.reload(); }}>Retry</button>
          </div>
        </Show>
        <For each={top()}>
          {(app) => (
            <div
              class={`tree-item ${selected() === `app:${app.id}` ? "selected" : ""}`}
              style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}
              data-kind="app"
              data-depth={props.depth}
              onFocus={() => setSelected(`app:${app.id}`)}
              onClick={() => setSelected(`app:${app.id}`)}
              onDblClick={() => openApp(app)}
              onContextMenu={(e) => { setSelected(`app:${app.id}`); openContextMenu(e, appMenuItems(props.conn, app)); }}
              tabIndex={0}
            >
              <span class="tree-chev" />
              <span class="tree-ic"><StatusIcon status={appStatus(app)} /></span>
              <span class="name">{app.name}</span>
              <span class="tree-muted" title={app.id}>{formatTime(latestAttempt(app)?.startTime)}</span>
            </div>
          )}
        </For>
        <Show when={!apps.loading() && !apps.error()}>
          <div
            class="tree-item muted"
            style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}
            data-kind="more"
            data-depth={props.depth}
            onClick={() => openConnection(props.conn)}
            onDblClick={() => openConnection(props.conn)}
            tabIndex={0}
          >
            <span class="tree-chev" /><span class="tree-ic" /><span class="name">Show all…</span>
          </div>
        </Show>
      </>
    );
  }

  function ConnChildren(props: { conn: Connection; depth: number }) {
    return (
      <>
        <Show when={props.conn.type === "zeppelin"}>
          <NoteTree conn={props.conn} nodes={notes()[props.conn.id] ?? []} depth={props.depth} />
        </Show>
        <Show when={props.conn.type === "spark-history"}>
          <SparkAppsTree conn={props.conn} depth={props.depth} />
        </Show>
        <Show when={props.conn.type !== "zeppelin" && props.conn.type !== "spark-history"}>
          <div
            class="tree-item muted"
            data-kind="more"
            data-depth={props.depth}
            tabIndex={0}
            style={indentStyle(props.depth)}
            onDblClick={() => openConnection(props.conn)}
          >
            <span class="tree-chev" /><span class="tree-ic" /><span class="name">Open to browse</span>
          </div>
        </Show>
      </>
    );
  }

  function isFolderOpen(conn: Connection, node: NoteNode): boolean {
    return expanded()[noteFolderKey(conn.id, node.path)] === true;
  }

  function toggleNoteDir(conn: Connection, node: NoteNode) {
    setExpandedEntry(noteFolderKey(conn.id, node.path), !isFolderOpen(conn, node));
  }
  const hasFilterText = (text: string) => text.toLowerCase().includes(filter().toLowerCase());
  // A connection matches by its name or by the path of its group.
  const matches = (conn: Connection) => {
    if (filter() === "" || hasFilterText(conn.name)) return true;
    const container = containerOfConn(conn);
    return container !== null && hasFilterText(groupPath(state.groups, container));
  };
  const groupIsShown = (groupId: string) => filter() === "" || connectionsIn(groupId).some(matches);

  const zeppelinConns = () => state.connections.filter((c) => c.type === "zeppelin" && c.enabled !== false);

  const showsNotes = (c: Connection) => sidebarMode() === "notebooks" || expanded()[c.id] === true;
  // The saved connections come after the first mount. A new or copied connection does not start this, because its password can come later.
  createEffect(on([connectionLoads, sidebarMode], () => {
    for (const c of zeppelinConns()) if (showsNotes(c) && !notes()[c.id]) void loadNotes(c);
  }));

  function GroupRow(props: { group: ConnectionGroup; depth: number }) {
    const key = () => groupKey(props.group.id);
    const open = () => isGroupOpen(props.group.id);
    return (
      <div
        class={`tree-item ${selected() === key() ? "selected" : ""} ${treeDrag.drag()?.target === props.group.id ? "drop-target" : ""}`}
        data-kind="group"
        data-id={props.group.id}
        data-key={key()}
        data-depth={props.depth}
        data-group-id={props.group.id}
        data-container={groupParent(props.group) ?? ""}
        aria-expanded={open()}
        style={indentStyle(props.depth)}
        tabIndex={0}
        onFocus={() => setSelected(key())}
        onMouseDown={(e) => treeDrag.start(e, { kind: "group", id: props.group.id, name: props.group.name })}
        onClick={() => { if (!treeDrag.clickIsPartOfDrag()) setSelected(key()); }}
        onDblClick={() => toggleGroup(props.group.id)}
        onContextMenu={(e) => {
          setSelected(key());
          openContextMenu(e, groupMenuItems(props.group, e.clientX, e.clientY));
        }}
      >
        <span class="tree-chev" onClick={(e) => { e.stopPropagation(); toggleGroup(props.group.id); }}>
          {open() ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <span class="tree-ic">
          {open() ? <FolderOpen size={16} class="tree-icon" /> : <Folder size={16} class="tree-icon" />}
        </span>
        <RowName rowKey={key()} name={props.group.name} />
        <span class="tree-muted">{connectionsIn(props.group.id).length}</span>
      </div>
    );
  }

  function ConnRow(props: { conn: Connection; depth: number }) {
    const conn = () => props.conn;
    return (
      <div
        class={`tree-item ${selected() === conn().id ? "selected" : ""} ${conn().enabled === false ? "disabled" : ""}`}
        data-kind="conn"
        data-id={conn().id}
        data-key={conn().id}
        data-depth={props.depth}
        data-container={containerOfConn(conn()) ?? ""}
        aria-expanded={expanded()[conn().id] === true}
        data-drop-kind={dropKindInTree(conn().type)}
        data-drop-conn={conn().id}
        data-drop-path={conn().type === "hdfs" ? "/" : ""}
        style={indentStyle(props.depth)}
        tabIndex={0}
        onFocus={() => setSelected(conn().id)}
        onMouseDown={(e) => treeDrag.start(e, { kind: "conn", id: conn().id, name: conn().name })}
        onClick={() => { if (!treeDrag.clickIsPartOfDrag()) setSelected(conn().id); }}
        onDblClick={() => openConnection(conn())}
        onContextMenu={(e) => {
          setSelected(conn().id);
          openContextMenu(e, menuItems(conn()));
        }}
      >
        <span class="tree-chev" onClick={(e) => { e.stopPropagation(); toggleConn(conn()); }}>
          {expanded()[conn().id] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <span class="tree-ic" title={tunnelInfo()[conn().id] ? `via SSH ${tunnelInfo()[conn().id]}` : undefined}>
          <TypeIcon type={conn().type} />
        </span>
        <RowName rowKey={conn().id} name={conn().name} />
        <Show when={conn().enabled === false}>
          <span class="disabled-tag">Disabled</span>
        </Show>
        <Show when={connStatus()[conn().id] === "err"}>
          <span class="status-dot err" title={connErr()[conn().id]} />
        </Show>
      </div>
    );
  }

  // Groups come first, as folders do in Finder.
  function TreeLevel(props: { groupId: string | null; depth: number }) {
    return (
      <>
        <For each={childGroups(state.groups, props.groupId, sortMode()).filter((g) => groupIsShown(g.id))}>
          {(group) => (
            <>
              <GroupRow group={group} depth={props.depth} />
              <Show when={isGroupOpen(group.id)}>
                <TreeLevel groupId={group.id} depth={props.depth + 1} />
              </Show>
            </>
          )}
        </For>
        <For each={childConnections(state.connections, state.groups, props.groupId, sortMode()).filter(matches)}>
          {(conn) => (
            <>
              <ConnRow conn={conn} depth={props.depth} />
              <Show when={conn.enabled !== false && expanded()[conn.id]}>
                <ConnChildren conn={conn} depth={props.depth + 1} />
              </Show>
            </>
          )}
        </For>
      </>
    );
  }

  const connectionsPanel = (
    <>
      <div class="explorer-header">
        <span class="explorer-title">Connections</span>
        <button class="icon-btn" title="Add connection" ref={addBtn} onClick={openDialog}><Plus /></button>
        <button class="icon-btn" title="New group (⇧⌘N)" onClick={() => newGroup(null)}><FolderPlus /></button>
        <button class="icon-btn" title="Open file" onClick={() => void openLocalFile()}><FolderOpen /></button>
      </div>
      <div class="explorer-filter">
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      </div>
      <div
        class={`tree ${treeDrag.drag()?.target === null ? "drop-root" : ""} ${treeDrag.drag() ? "dragging" : ""}`}
        role="tree"
        onKeyDown={onTreeKeyDown}
        onContextMenu={(e) => openContextMenu(e, treeMenuItems(e.clientX, e.clientY))}
      >
        <Show when={state.connections.length === 0 && state.groups.length === 0}>
          <div class="tree-empty">
            No connections yet<br />
            <button class="link-button" onClick={(e) => openAddMenuBelow(e.currentTarget)}>Add connection</button>
          </div>
        </Show>
        <TreeLevel groupId={null} depth={0} />
      </div>
      <Show when={treeDrag.drag()}>
        {(dragged) => (
          <div class="drag-ghost" style={{ left: `${dragged().x}px`, top: `${dragged().y}px` }}>
            {dragged().kind === "group"
              ? <Folder size={14} />
              : <TypeIcon type={connectionById(dragged().id)?.type} />}
            <span class="name">{dragged().name}</span>
          </div>
        )}
      </Show>
    </>
  );

  const notebooksPanel = (
    <>
      <div class="explorer-header">
        <span class="explorer-title">Notebooks</span>
      </div>
      <div class="tree">
        <Show when={zeppelinConns().length === 0}>
          <div class="tree-empty">No Zeppelin connections</div>
        </Show>
        <For each={zeppelinConns()}>
          {(conn) => (
            <>
              <div class="tree-group">{conn.name}</div>
              <NoteTree conn={conn} nodes={notes()[conn.id] ?? []} depth={1} />
            </>
          )}
        </For>
      </div>
    </>
  );

  return (
    <>
      <Show when={sidebarMode() === "notebooks"} fallback={connectionsPanel}>
        {notebooksPanel}
      </Show>
      <Show when={dialog() !== "closed"}>
        <ConnectionDialog
          conn={editTarget()!}
          isNew={dialogIsNew()}
          onClose={() => setDialog("closed")}
          onSaved={(conn) => {
            closeTunnelFor(conn.id);
            void queryClient.resetQueries({ queryKey: [conn.id] });
            if (conn.type === "zeppelin") void loadNotes(conn);
            refreshConnectionStatus(conn.id);
          }}
        />
      </Show>
      <Show when={addMenu()}>
        {(m) => (
          <AddConnectionMenu
            x={m().x}
            y={m().y}
            onPick={openDialogFor}
            onClose={() => setAddMenu(null)}
          />
        )}
      </Show>
    </>
  );
}
