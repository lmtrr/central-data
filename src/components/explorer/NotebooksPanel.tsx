import { createMemo, createSignal, For, Show } from "solid-js";
import FilePlus from "lucide-solid/icons/file-plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import type { Connection } from "../../connections/types";
import { openMenuBelow } from "../../contextmenu";
import { createNote } from "../../zeppelin/noteCommands";
import { filterNotesTree } from "../../zeppelin/noteTree";
import FilterField from "../FilterField";
import { focusFirstRow, moveInTree, treeKeyHandler } from "../treeKeys";
import TypeIcon from "../TypeIcon";
import { connectionTooltip, type Explorer } from "./explorer";
import { zeppelinConnections } from "./noteLists";
import { Chevron } from "./rows";
import ZeppelinNotes from "./ZeppelinNotes";

const headingKey = (connId: string) => `notebooks:${connId}`;

/** The notes of all Zeppelin connections. */
export default function NotebooksPanel(props: { explorer: Explorer }) {
  const { tree, notes } = props.explorer;
  const [filter, setFilter] = createSignal("");
  const query = () => filter().trim();
  let treeElement: HTMLDivElement | undefined;

  // A connection stays in the list when its notes are not known.
  function hasShownNotes({ id }: Connection): boolean {
    const nodes = notes.nodes(id);
    return query() === "" || notes.hasFailed(id) || !nodes || filterNotesTree(nodes, query()).length > 0;
  }
  const shown = createMemo(() => zeppelinConnections().filter(hasShownNotes));
  const isOpen = (conn: Connection) => query() !== "" || tree.isOpen(headingKey(conn.id)) !== false;

  function toggle(conn: Connection) {
    if (query() !== "") return;
    tree.setOpen(headingKey(conn.id), !isOpen(conn));
  }

  function newNoteFrom(button: HTMLElement) {
    const create = (conn: Connection) => void createNote(conn);
    const conns = zeppelinConnections();
    if (conns.length === 1) return create(conns[0]);
    openMenuBelow(button, conns.map((conn) => ({ label: conn.name, onClick: () => create(conn) })));
  }

  function Heading(row: { conn: Connection }) {
    const key = () => headingKey(row.conn.id);
    return (
      <div
        class={tree.rowClass(key())}
        role="treeitem"
        aria-selected={tree.isSelected(key())}
        aria-expanded={isOpen(row.conn)}
        title={connectionTooltip(row.conn)}
        data-depth={0}
        tabIndex={0}
        onFocus={() => tree.select(key())}
        onClick={(e) => tree.click(e, key(), () => toggle(row.conn))}
      >
        <span class="tree-chev"><Chevron open={isOpen(row.conn)} /></span>
        <span class="tree-ic"><TypeIcon type={row.conn.type} /></span>
        <span class="name">{row.conn.name}</span>
      </div>
    );
  }

  return (
    <>
      <div class="explorer-header">
        <span class="explorer-title">Notebooks</span>
        <Show when={zeppelinConnections().length > 0}>
          <button class="icon-btn" title="New note" onClick={(e) => newNoteFrom(e.currentTarget)}><FilePlus /></button>
          <button class="icon-btn" title="Refresh" onClick={() => zeppelinConnections().forEach((c) => void notes.refresh(c))}><RefreshCw /></button>
        </Show>
      </div>
      <FilterField label="Filter notes" value={filter()} onChange={setFilter} onArrowDown={() => focusFirstRow(treeElement)} />
      <div ref={treeElement} class="tree" role={shown().length > 0 ? "tree" : "group"} aria-label="Notebooks" onKeyDown={treeKeyHandler(moveInTree)}>
        <Show when={zeppelinConnections().length === 0}>
          <div class="tree-empty">No Zeppelin connections</div>
        </Show>
        <Show when={zeppelinConnections().length > 0 && shown().length === 0}>
          <div class="tree-empty">No notes match</div>
        </Show>
        <For each={shown()}>
          {(conn) => (
            <>
              <Heading conn={conn} />
              <Show when={isOpen(conn)}>
                <ZeppelinNotes explorer={props.explorer} conn={conn} depth={1} query={query()} />
              </Show>
            </>
          )}
        </For>
      </div>
    </>
  );
}
