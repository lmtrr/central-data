import { Show } from "solid-js";
import type { ConnectionGroup } from "../../connections/groups";
import { connectionCheck } from "../../connections/status";
import type { Connection, ConnectionType } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { isDropKind } from "../../dragdrop";
import { connectionTabKey } from "../../openTab";
import { state } from "../../store";
import RenameInput from "../RenameInput";
import TypeIcon from "../TypeIcon";
import type { ConnectionActions } from "./connectionActions";
import type { ConnectionMenus } from "./connectionMenus";
import { hasChildren, type ConnectionTree } from "./connectionTree";
import { connectionTooltip, openConnection, type Explorer } from "./explorer";
import { connectionsIn, groupKey, groupOf, parentOf } from "./groupTree";
import { Chevron, FolderIcon } from "./rows";
import { indentStyle } from "./treeState";

// The tree does not know the home folder of an SFTP server, so a file has no destination there.
const dropKindInTree = (type: ConnectionType) => (isDropKind(type) && type !== "sftp" ? type : undefined);

export interface RowContext {
  explorer: Explorer;
  actions: ConnectionActions;
  menus: ConnectionMenus;
  rows: ConnectionTree;
}

function RowName(props: { actions: ConnectionActions; rowKey: string; name: string }) {
  return (
    <Show when={props.actions.isRenaming(props.rowKey)} fallback={<span class="name">{props.name}</span>}>
      <RenameInput
        name={props.name}
        onCommit={(name) => props.actions.finishRename(props.rowKey, name)}
        onCancel={() => props.actions.finishRename(props.rowKey)}
      />
    </Show>
  );
}

/** The row of a group. */
export function GroupRow(props: { context: RowContext; group: ConnectionGroup; depth: number }) {
  const { context } = props;
  const { tree } = context.explorer;
  const { rows, menus } = context;
  const key = () => groupKey(props.group.id);
  const open = () => rows.isGroupOpen(props.group.id);
  return (
    <div
      class={`${tree.rowClass(key())} ${rows.drag()?.target === props.group.id ? "drop-target" : ""}`}
      role="treeitem"
      aria-selected={tree.isSelected(key())}
      title={props.group.name}
      data-kind="group"
      data-id={props.group.id}
      data-key={key()}
      data-depth={props.depth}
      data-group-id={props.group.id}
      data-container={parentOf(props.group) ?? ""}
      aria-expanded={open()}
      style={indentStyle(props.depth)}
      tabIndex={0}
      onFocus={() => tree.select(key())}
      onMouseDown={(e) => rows.onRowMouseDown(e, key(), { kind: "group", id: props.group.id, name: props.group.name })}
      onClick={(e) => rows.onRowClick(e, key(), () => rows.toggleGroup(props.group.id))}
      onContextMenu={(e) => {
        tree.select(key());
        openContextMenu(e, menus.groupItems(props.group, e.clientX, e.clientY));
      }}
    >
      <span class="tree-chev" onClick={(e) => { e.stopPropagation(); rows.toggleGroup(props.group.id); }}>
        <Chevron open={open()} />
      </span>
      <span class="tree-ic"><FolderIcon open={open()} /></span>
      <RowName actions={context.actions} rowKey={key()} name={props.group.name} />
      <span class="tree-muted">{connectionsIn(props.group.id).length}</span>
    </div>
  );
}

/** The row of a connection. */
export function ConnRow(props: { context: RowContext; conn: Connection; depth: number }) {
  const { context } = props;
  const { tree, tunnels } = context.explorer;
  const { rows, menus } = context;
  const conn = () => props.conn;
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
      data-depth={props.depth}
      data-container={groupOf(conn()) ?? ""}
      aria-expanded={hasChildren(conn()) ? rows.isConnOpen(conn()) : undefined}
      data-drop-kind={dropKindInTree(conn().type)}
      data-drop-conn={conn().id}
      data-drop-path={conn().type === "hdfs" ? "/" : ""}
      style={indentStyle(props.depth)}
      tabIndex={0}
      onFocus={() => tree.select(conn().id)}
      onMouseDown={(e) => rows.onRowMouseDown(e, conn().id, { kind: "conn", id: conn().id, name: conn().name })}
      onClick={(e) => rows.onRowClick(e, conn().id, () => openConnection(context.explorer, conn()))}
      onContextMenu={(e) => {
        tree.select(conn().id);
        openContextMenu(e, menus.connectionItems(conn()));
      }}
    >
      <Show when={hasChildren(conn())} fallback={<span class="tree-chev" />}>
        <span class="tree-chev" onClick={(e) => { e.stopPropagation(); rows.toggleConn(conn()); }}>
          <Chevron open={rows.isConnOpen(conn())} />
        </span>
      </Show>
      <span class="tree-ic" title={tunnelHost() ? `via SSH ${tunnelHost()}` : undefined}>
        <TypeIcon type={conn().type} />
      </span>
      <RowName actions={context.actions} rowKey={conn().id} name={conn().name} />
      <Show when={conn().enabled === false}>
        <span class="disabled-tag">Disabled</span>
      </Show>
      <Show when={connectionCheck(conn().id)?.state === "error"}>
        <span class="status-dot err" title={connectionCheck(conn().id)?.text} />
      </Show>
    </div>
  );
}
