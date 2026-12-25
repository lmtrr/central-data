import { For } from "solid-js";
import CopyIcon from "lucide-solid/icons/copy";
import FolderOpen from "lucide-solid/icons/folder-open";
import PinOff from "lucide-solid/icons/pin-off";
import { copyOrReport } from "../../clipboard";
import type { Connection } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { folderLabel, pinnedFolders, togglePin, UNPIN_LABEL } from "../../pinnedFolders";
import { openFolder } from "../../viewRequests";
import type { MenuItem } from "../PopupMenu";
import { SEPARATOR, type Explorer } from "./explorer";
import { FolderIcon } from "./rows";
import { indentStyle } from "./treeState";

export default function PinnedFolders(props: { explorer: Explorer; conn: Connection; depth: number }) {
  const { tree, tunnels } = props.explorer;
  const pinKey = (folder: string) => `pin:${props.conn.id}:${folder}`;

  function open(folder: string) {
    tunnels.ensure(props.conn);
    openFolder(props.conn, folder);
  }

  const menuItems = (folder: string): MenuItem[] => [
    { label: "Open", icon: FolderOpen, onClick: () => open(folder) },
    { label: "Copy Path", icon: CopyIcon, onClick: () => copyOrReport(folder) },
    SEPARATOR,
    { label: UNPIN_LABEL, icon: PinOff, onClick: () => togglePin(props.conn.id, folder) },
  ];

  return (
    <For each={pinnedFolders(props.conn.id)}>
      {(folder) => (
        <div
          class={tree.rowClass(pinKey(folder))}
          role="treeitem"
          aria-selected={tree.isSelected(pinKey(folder))}
          title={folder}
          style={indentStyle(props.depth)}
          data-kind="pin"
          data-depth={props.depth}
          onFocus={() => tree.select(pinKey(folder))}
          onClick={(e) => tree.click(e, pinKey(folder), () => open(folder))}
          onContextMenu={(e) => { tree.select(pinKey(folder)); openContextMenu(e, menuItems(folder)); }}
          tabIndex={0}
        >
          <span class="tree-chev" />
          <span class="tree-ic"><FolderIcon /></span>
          <span class="name">{folderLabel(folder)}</span>
        </div>
      )}
    </For>
  );
}
