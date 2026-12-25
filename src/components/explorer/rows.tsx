import { Show } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import { indentStyle } from "./treeState";

const CHEVRON_SIZE = 12;
const ICON_SIZE = 16;

export function Chevron(props: { open: boolean }) {
  return <>{props.open ? <ChevronDown size={CHEVRON_SIZE} /> : <ChevronRight size={CHEVRON_SIZE} />}</>;
}

export function FolderIcon(props: { open?: boolean }) {
  return <>{props.open ? <FolderOpen size={ICON_SIZE} class="tree-icon" /> : <Folder size={ICON_SIZE} class="tree-icon" />}</>;
}

/** Tells the state of a list that is not in the tree yet. */
export function StatusRow(props: { depth: number; text: string; onRetry?: () => void }) {
  return (
    <div
      class={`tree-item ${props.onRetry ? "error" : "muted"}`}
      role="treeitem"
      aria-selected={false}
      title={props.text}
      style={indentStyle(props.depth)}
    >
      <span class="tree-chev" /><span class="tree-ic" /><span class="name">{props.text}</span>
      <Show when={props.onRetry}>
        <button class="link-button" onClick={() => props.onRetry?.()}>Retry</button>
      </Show>
    </div>
  );
}
