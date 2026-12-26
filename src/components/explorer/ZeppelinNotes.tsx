import { createMemo, For, Show } from "solid-js";
import CopyIcon from "lucide-solid/icons/copy";
import FilePlus from "lucide-solid/icons/file-plus";
import Notebook from "lucide-solid/icons/notebook";
import Upload from "lucide-solid/icons/upload";
import { copyOrReport } from "../../clipboard";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { pickAndUpload } from "../../dragdrop";
import { dragOut } from "../../dragout";
import { state } from "../../store";
import { filterNotesTree, type NoteNode } from "../../zeppelin/noteTree";
import { noteCommands } from "../../zeppelin/noteCommands";
import { noteTabKey, openNote } from "../../zeppelin/noteList";
import type { MenuItem } from "../PopupMenu";
import { commonItems, SEPARATOR, type Explorer } from "./explorer";
import { createNote } from "./newNote";
import { Chevron, FolderIcon, StatusRow } from "./rows";
import { indentStyle } from "./treeState";

const ICON_SIZE = 16;

const folderKey = (connId: string, path: string) => `notes:${connId}:${path}`;
const parentFolder = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

const rowKey = (conn: Connection, node: NoteNode) =>
  (node.note ? noteTabKey(conn.id, node.note.id) : folderKey(conn.id, node.path));
const isActiveNote = (conn: Connection, node: NoteNode) =>
  node.note !== undefined && state.activeTab === noteTabKey(conn.id, node.note.id);

function menuItems(explorer: Explorer, conn: Connection, node: NoteNode): MenuItem[] {
  if (node.note) return [...noteCommands(conn, node.note), SEPARATOR, ...commonItems(explorer, conn)];
  return [
    { label: "New Note…", icon: FilePlus, onClick: () => void createNote(explorer.notes, conn, node.path) },
    { label: "Upload from Disk…", icon: Upload, onClick: () => void pickAndUpload({ kind: "zeppelin", connId: conn.id, path: node.path }) },
    { label: "Copy Folder Path", icon: CopyIcon, onClick: () => copyOrReport(`/${node.path}`) },
    SEPARATOR,
    ...commonItems(explorer, conn),
  ];
}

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

interface TreeProps {
  explorer: Explorer;
  conn: Connection;
  depth: number;
  /** The filter of the notes. A folder stays open during a search. */
  query: string;
}

function NoteTree(props: TreeProps & { nodes: NoteNode[] }) {
  const { tree } = props.explorer;
  const isFolderOpen = (node: NoteNode) => props.query !== "" || tree.isOpen(folderKey(props.conn.id, node.path)) === true;

  function toggleFolder(node: NoteNode) {
    if (props.query !== "") return;
    tree.setOpen(folderKey(props.conn.id, node.path), !isFolderOpen(node));
  }

  function openRow(node: NoteNode) {
    if (node.note) openNote(props.conn, node.note);
    else toggleFolder(node);
  }

  return (
    <For each={props.nodes}>
      {(node) => {
        const key = () => rowKey(props.conn, node);
        const isActive = () => isActiveNote(props.conn, node);
        return (
          <>
            <div
              class={`${tree.rowClass(key())} ${isActive() ? "current" : ""}`}
              role="treeitem"
              aria-selected={tree.isSelected(key())}
              aria-current={isActive() ? "page" : undefined}
              title={node.name}
              data-kind="note"
              data-depth={props.depth}
              aria-expanded={node.note ? undefined : isFolderOpen(node)}
              tabIndex={0}
              data-drop-kind="zeppelin"
              data-drop-conn={props.conn.id}
              data-drop-path={node.note ? parentFolder(node.path) : node.path}
              data-drop-file={node.note ? "true" : undefined}
              draggable={node.note !== undefined}
              onDragStart={(e) => dragNote(e, props.conn, node)}
              style={indentStyle(props.depth)}
              onFocus={() => tree.select(key())}
              onClick={(e) => tree.click(e, key(), () => openRow(node))}
              onContextMenu={(e) => { tree.select(key()); openContextMenu(e, menuItems(props.explorer, props.conn, node)); }}
            >
              <span class="tree-chev"><Show when={!node.note}><Chevron open={isFolderOpen(node)} /></Show></span>
              <span class="tree-ic">
                <Show when={node.note} fallback={<FolderIcon open={isFolderOpen(node)} />}>
                  <Notebook size={ICON_SIZE} class="tree-icon" />
                </Show>
              </span>
              <span class="name">{node.name}</span>
            </div>
            <Show when={!node.note && isFolderOpen(node)}>
              <NoteTree {...props} nodes={node.children} depth={props.depth + 1} />
            </Show>
          </>
        );
      }}
    </For>
  );
}

/** The notes of one Zeppelin connection. */
export default function ZeppelinNotes(props: TreeProps) {
  const { notes } = props.explorer;
  const nodes = () => notes.nodes(props.conn.id);
  const shownNodes = createMemo(() => filterNotesTree(nodes() ?? [], props.query));
  const hasFailed = () => notes.hasFailed(props.conn.id);
  return (
    <>
      <Show when={notes.isLoading(props.conn.id) && !nodes()}>
        <StatusRow depth={props.depth} text="Loading…" />
      </Show>
      <Show when={hasFailed()}>
        <StatusRow depth={props.depth} text="Failed to load notes" onRetry={() => void notes.load(props.conn)} />
      </Show>
      <Show when={!hasFailed() && nodes()?.length === 0}>
        <StatusRow depth={props.depth} text="No notes" />
      </Show>
      <NoteTree {...props} nodes={shownNodes()} />
    </>
  );
}
