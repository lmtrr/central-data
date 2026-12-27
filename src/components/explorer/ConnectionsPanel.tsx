import { For, Show } from "solid-js";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Plus from "lucide-solid/icons/plus";
import type { Connection } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { openLocalFile } from "../../openFile";
import { connectionById } from "../../store";
import FilterField from "../FilterField";
import { focusFirstRow, treeKeyHandler } from "../treeKeys";
import TypeIcon from "../TypeIcon";
import { createConnectionActions } from "./connectionActions";
import { connectionMenus, type OpenAddMenu } from "./connectionMenus";
import { ConnRow, GroupRow, type RowContext } from "./ConnectionRows";
import { createConnectionTree } from "./connectionTree";
import type { Explorer } from "./explorer";
import { connectionsAt, groupsAt } from "./groupTree";
import PinnedFolders from "./PinnedFolders";
import SparkApps from "./SparkApps";
import ZeppelinNotes from "./ZeppelinNotes";

const GHOST_ICON_SIZE = 14;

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
  const actions = createConnectionActions(explorer);
  const menus = connectionMenus({
    explorer, actions, openAddMenu: (...place) => props.openAddMenu(...place), onEdit: (conn) => props.onEdit(conn),
  });
  let treeElement: HTMLDivElement | undefined;

  const rows = createConnectionTree(explorer, actions);
  const context: RowContext = { explorer, actions, menus, rows };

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
        <For each={groupsAt(level.groupId).filter(rows.groupIsShown)}>
          {(group) => (
            <>
              <GroupRow context={context} group={group} depth={level.depth} />
              <Show when={rows.isGroupOpen(group.id)}>
                <TreeLevel groupId={group.id} depth={level.depth + 1} />
              </Show>
            </>
          )}
        </For>
        <For each={connectionsAt(level.groupId).filter(rows.matches)}>
          {(conn) => (
            <>
              <ConnRow context={context} conn={conn} depth={level.depth} />
              <Show when={rows.isConnOpen(conn)}>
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
      <FilterField label="Filter connections" value={rows.filter()} onChange={rows.setFilter} onArrowDown={() => focusFirstRow(treeElement)} />
      <div
        ref={treeElement}
        class={`tree ${rows.drag()?.target === null ? "drop-root" : ""} ${rows.drag() ? "dragging" : ""}`}
        role={rows.isTreeEmpty() || rows.hasNoMatch() ? "group" : "tree"}
        aria-label="Connections"
        onKeyDown={treeKeyHandler(rows.rowAction)}
        onContextMenu={(e) => openContextMenu(e, menus.treeItems(e.clientX, e.clientY))}
      >
        <Show when={rows.isTreeEmpty()}>
          <div class="tree-empty">
            No connections yet<br />
            <button class="link-button" onClick={(e) => props.openAddMenuBelow(e.currentTarget)}>Add connection</button>
          </div>
        </Show>
        <Show when={rows.hasNoMatch()}>
          <div class="tree-empty">No connections match</div>
        </Show>
        <TreeLevel groupId={null} depth={0} />
      </div>
      <Show when={rows.drag()}>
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
