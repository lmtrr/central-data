import { createSignal, For, Show } from "solid-js";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Plus from "lucide-solid/icons/plus";
import type { ConnectionGroup } from "../../connections/groups";
import { connectionCheck } from "../../connections/status";
import type { Connection, ConnectionType } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { isDropKind } from "../../dragdrop";
import { openLocalFile } from "../../openFile";
import { pinnedFolders } from "../../pinnedFolders";
import { connectionById, connectionTabKey, state } from "../../store";
import FilterField from "../FilterField";
import RenameInput from "../RenameInput";
import { createTreeDrag, type DragItem } from "../treeDrag";
import { focusFirstRow, moveInTree, treeKeyHandler } from "../treeKeys";
import TypeIcon from "../TypeIcon";
import { createConnectionActions } from "./connectionActions";
import { connectionMenus, type OpenAddMenu } from "./connectionMenus";
import { connectionTooltip, openConnection, type Explorer } from "./explorer";
import { connectionsAt, connectionsIn, groupById, groupKey, groupOf, groupsAt, isValidDropTarget, matchesFilter, parentOf } from "./groupTree";
import PinnedFolders from "./PinnedFolders";
import { Chevron, FolderIcon } from "./rows";
import SparkApps from "./SparkApps";
import { indentStyle } from "./treeState";
import ZeppelinNotes from "./ZeppelinNotes";

const GHOST_ICON_SIZE = 14;

// The tree does not know the home folder of an SFTP server, so a file has no destination there.
const dropKindInTree = (type: ConnectionType) => (isDropKind(type) && type !== "sftp" ? type : undefined);

const hasChildren = (conn: Connection) => conn.enabled !== false &&
  (conn.type === "zeppelin" || conn.type === "spark-history" || pinnedFolders(conn.id).length > 0);

interface Props {
  explorer: Explorer;
  openAddMenu: OpenAddMenu;
  openAddMenuBelow: (button: HTMLElement) => void;
  onEdit: (conn: Connection) => void;
  addButtonRef: (button: HTMLButtonElement) => void;
}

/** The connections in their groups, with the content of the open connections. */
export default function ConnectionsPanel(props: Props) {
  const { explorer } = props;
  const { tree, notes, tunnels } = explorer;
  const actions = createConnectionActions(explorer);
  const menus = connectionMenus({
    explorer, actions, openAddMenu: (...place) => props.openAddMenu(...place), onEdit: (conn) => props.onEdit(conn),
  });
  const [filter, setFilter] = createSignal("");
  let treeElement: HTMLDivElement | undefined;

  const isGroupOpen = (id: string) => filter() !== "" || tree.isOpen(groupKey(id)) !== false;
  const isConnOpen = (conn: Connection) => hasChildren(conn) && tree.isOpen(conn.id) === true;
  const matches = (conn: Connection) => matchesFilter(conn, filter());
  const groupIsShown = (group: ConnectionGroup) => filter() === "" || connectionsIn(group.id).some(matches);
  const isTreeEmpty = () => state.connections.length === 0 && state.groups.length === 0;
  const hasNoMatch = () => filter() !== "" && !isTreeEmpty() && !state.connections.some(matches);

  function toggleGroup(id: string) {
    // The filter keeps all groups open, so a change would show only after the filter is clear.
    if (filter() !== "") return;
    tree.setOpen(groupKey(id), !isGroupOpen(id));
  }

  function toggleConn(conn: Connection) {
    const isOpen = !isConnOpen(conn);
    tree.setOpen(conn.id, isOpen);
    if (isOpen && conn.type === "zeppelin" && !notes.nodes(conn.id)) void notes.load(conn);
  }

  const treeDrag = createTreeDrag({
    isValidTarget: isValidDropTarget,
    onDrop: actions.drop,
    onRestOnGroup: (groupId) => tree.setOpen(groupKey(groupId), true),
  });

  // A press outside the name field ends the rename before the click comes. This click must not open the row.
  let pressedInRename: string | null = null;

  function onRowMouseDown(e: MouseEvent, key: string, item: DragItem) {
    pressedInRename = actions.isRenaming(key) ? key : null;
    treeDrag.start(e, item);
  }

  function onRowClick(e: MouseEvent, key: string, open: () => void) {
    const endedRename = pressedInRename === key;
    pressedInRename = null;
    if (treeDrag.clickIsPartOfDrag() || endedRename || actions.isRenaming(key)) return;
    tree.click(e, key, open);
  }

  function openRow(row: HTMLElement, conn?: Connection, group?: ConnectionGroup): boolean {
    if (conn) openConnection(explorer, conn);
    else if (group) toggleGroup(group.id);
    else row.click();
    return true;
  }

  // The keys of Finder for the rows of the tree.
  function rowAction(e: KeyboardEvent, row: HTMLElement): boolean {
    const command = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const conn = row.dataset.kind === "conn" ? connectionById(row.dataset.id ?? "") : undefined;
    const group = row.dataset.kind === "group" ? groupById(row.dataset.id) : undefined;
    if (command && e.shiftKey && key === "n") { actions.newGroup(group?.id ?? (conn ? groupOf(conn) : null)); return true; }
    if (command && (key === "o" || key === "arrowdown")) return openRow(row, conn, group);
    if (command && key === "backspace" && conn) { void actions.remove(conn); return true; }
    if (command && key === "backspace" && group) { void actions.removeGroup(group); return true; }
    if (command && key === "d" && conn) { actions.duplicate(conn); return true; }
    if (command) return false;
    if (key !== "enter" && key !== "f2") return moveInTree(e, row);
    if (row.dataset.key && (conn || group)) { actions.startRename(row.dataset.key); return true; }
    return openRow(row, conn, group);
  }

  function RowName(row: { rowKey: string; name: string }) {
    return (
      <Show when={actions.isRenaming(row.rowKey)} fallback={<span class="name">{row.name}</span>}>
        <RenameInput
          name={row.name}
          onCommit={(name) => actions.finishRename(row.rowKey, name)}
          onCancel={() => actions.finishRename(row.rowKey)}
        />
      </Show>
    );
  }

  function GroupRow(row: { group: ConnectionGroup; depth: number }) {
    const key = () => groupKey(row.group.id);
    const open = () => isGroupOpen(row.group.id);
    return (
      <div
        class={`${tree.rowClass(key())} ${treeDrag.drag()?.target === row.group.id ? "drop-target" : ""}`}
        role="treeitem"
        aria-selected={tree.isSelected(key())}
        title={row.group.name}
        data-kind="group"
        data-id={row.group.id}
        data-key={key()}
        data-depth={row.depth}
        data-group-id={row.group.id}
        data-container={parentOf(row.group) ?? ""}
        aria-expanded={open()}
        style={indentStyle(row.depth)}
        tabIndex={0}
        onFocus={() => tree.select(key())}
        onMouseDown={(e) => onRowMouseDown(e, key(), { kind: "group", id: row.group.id, name: row.group.name })}
        onClick={(e) => onRowClick(e, key(), () => toggleGroup(row.group.id))}
        onContextMenu={(e) => {
          tree.select(key());
          openContextMenu(e, menus.groupItems(row.group, e.clientX, e.clientY));
        }}
      >
        <span class="tree-chev" onClick={(e) => { e.stopPropagation(); toggleGroup(row.group.id); }}>
          <Chevron open={open()} />
        </span>
        <span class="tree-ic"><FolderIcon open={open()} /></span>
        <RowName rowKey={key()} name={row.group.name} />
        <span class="tree-muted">{connectionsIn(row.group.id).length}</span>
      </div>
    );
  }

  function ConnRow(row: { conn: Connection; depth: number }) {
    const conn = () => row.conn;
    const isCurrent = () => state.activeTab === connectionTabKey(conn().id);
    const tunnelHost = () => tunnels.host(conn().id);
    return (
      <div
        class={`${tree.rowClass(conn().id)} ${isCurrent() ? "current" : ""} ${conn().enabled === false ? "disabled" : ""}`}
        role="treeitem"
        aria-selected={tree.isSelected(conn().id)}
        aria-current={isCurrent() ? "page" : undefined}
        title={connectionTooltip(conn())}
        data-kind="conn"
        data-id={conn().id}
        data-key={conn().id}
        data-depth={row.depth}
        data-container={groupOf(conn()) ?? ""}
        aria-expanded={hasChildren(conn()) ? isConnOpen(conn()) : undefined}
        data-drop-kind={dropKindInTree(conn().type)}
        data-drop-conn={conn().id}
        data-drop-path={conn().type === "hdfs" ? "/" : ""}
        style={indentStyle(row.depth)}
        tabIndex={0}
        onFocus={() => tree.select(conn().id)}
        onMouseDown={(e) => onRowMouseDown(e, conn().id, { kind: "conn", id: conn().id, name: conn().name })}
        onClick={(e) => onRowClick(e, conn().id, () => openConnection(explorer, conn()))}
        onContextMenu={(e) => {
          tree.select(conn().id);
          openContextMenu(e, menus.connectionItems(conn()));
        }}
      >
        <Show when={hasChildren(conn())} fallback={<span class="tree-chev" />}>
          <span class="tree-chev" onClick={(e) => { e.stopPropagation(); toggleConn(conn()); }}>
            <Chevron open={isConnOpen(conn())} />
          </span>
        </Show>
        <span class="tree-ic" title={tunnelHost() ? `via SSH ${tunnelHost()}` : undefined}>
          <TypeIcon type={conn().type} />
        </span>
        <RowName rowKey={conn().id} name={conn().name} />
        <Show when={conn().enabled === false}>
          <span class="disabled-tag">Disabled</span>
        </Show>
        <Show when={connectionCheck(conn().id)?.state === "error"}>
          <span class="status-dot err" title={connectionCheck(conn().id)?.text} />
        </Show>
      </div>
    );
  }

  function ConnChildren(row: { conn: Connection; depth: number }) {
    return (
      <>
        <Show when={row.conn.type === "zeppelin"}>
          <ZeppelinNotes explorer={explorer} conn={row.conn} depth={row.depth} query="" />
        </Show>
        <Show when={row.conn.type === "spark-history"}>
          <SparkApps explorer={explorer} conn={row.conn} depth={row.depth} />
        </Show>
        <PinnedFolders explorer={explorer} conn={row.conn} depth={row.depth} />
      </>
    );
  }

  // Groups come first, as folders do in Finder.
  function TreeLevel(level: { groupId: string | null; depth: number }) {
    return (
      <>
        <For each={groupsAt(level.groupId).filter(groupIsShown)}>
          {(group) => (
            <>
              <GroupRow group={group} depth={level.depth} />
              <Show when={isGroupOpen(group.id)}>
                <TreeLevel groupId={group.id} depth={level.depth + 1} />
              </Show>
            </>
          )}
        </For>
        <For each={connectionsAt(level.groupId).filter(matches)}>
          {(conn) => (
            <>
              <ConnRow conn={conn} depth={level.depth} />
              <Show when={isConnOpen(conn)}>
                <ConnChildren conn={conn} depth={level.depth + 1} />
              </Show>
            </>
          )}
        </For>
      </>
    );
  }

  return (
    <>
      <div class="explorer-header">
        <span class="explorer-title">Connections</span>
        <button class="icon-btn" title="Add connection" ref={props.addButtonRef} onClick={(e) => props.openAddMenuBelow(e.currentTarget)}><Plus /></button>
        <button class="icon-btn" title="New group (⇧⌘N)" onClick={() => actions.newGroup(null)}><FolderPlus /></button>
        <button class="icon-btn" title="Open file" onClick={() => void openLocalFile()}><FolderOpen /></button>
      </div>
      <FilterField label="Filter connections" value={filter()} onChange={setFilter} onArrowDown={() => focusFirstRow(treeElement)} />
      <div
        ref={treeElement}
        class={`tree ${treeDrag.drag()?.target === null ? "drop-root" : ""} ${treeDrag.drag() ? "dragging" : ""}`}
        role="tree"
        onKeyDown={treeKeyHandler(rowAction)}
        onContextMenu={(e) => openContextMenu(e, menus.treeItems(e.clientX, e.clientY))}
      >
        <Show when={isTreeEmpty()}>
          <div class="tree-empty">
            No connections yet<br />
            <button class="link-button" onClick={(e) => props.openAddMenuBelow(e.currentTarget)}>Add connection</button>
          </div>
        </Show>
        <Show when={hasNoMatch()}>
          <div class="tree-empty">No connections match</div>
        </Show>
        <TreeLevel groupId={null} depth={0} />
      </div>
      <Show when={treeDrag.drag()}>
        {(dragged) => (
          <div class="drag-ghost" style={{ left: `${dragged().x}px`, top: `${dragged().y}px` }}>
            {dragged().kind === "group" ? <Folder size={GHOST_ICON_SIZE} /> : <TypeIcon type={connectionById(dragged().id)?.type} />}
            <span class="name">{dragged().name}</span>
          </div>
        )}
      </Show>
    </>
  );
}
