import { createSignal, For, Show, type JSX } from "solid-js";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import FilterInput from "../../../components/FilterInput";

interface Props<T extends { id: string }> {
  items: T[];
  nameOf: (item: T) => string;
  /** The plural name of the items, for the texts of an empty list. */
  noun: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  isSaving: boolean;
  onRefresh: () => void;
  onAdd: () => void;
  onRemove: () => void;
  /** More buttons in the toolbar. */
  actions?: JSX.Element;
  /** A faint text at the end of an item. */
  detailOf?: (item: T) => string | undefined;
}

/** The left side of a settings tab: the items with a filter and the buttons that change the list. */
export default function ItemList<T extends { id: string }>(props: Props<T>) {
  const [search, setSearch] = createSignal("");
  const query = () => search().trim().toLowerCase();
  const shown = () => props.items.filter((item) => props.nameOf(item).toLowerCase().includes(query()));
  const hasSelection = () => props.items.some((item) => item.id === props.selectedId);
  return (
    <div class="zs-left">
      <div class="zs-toolbar">
        <button class="icon-btn" title="Refresh" disabled={props.isSaving} onClick={() => props.onRefresh()}><RefreshCw size={13} /></button>
        <button class="icon-btn" title="Add" onClick={() => props.onAdd()}><Plus size={13} /></button>
        <button class="icon-btn" title="Remove" disabled={!hasSelection()} onClick={() => props.onRemove()}><Minus size={13} /></button>
        {props.actions}
        <FilterInput class="zs-search" placeholder="Search" value={search()} onChange={setSearch} />
      </div>
      <div class="zs-list">
        <For each={shown()} fallback={<div class="zs-empty">{query() ? `No ${props.noun} match` : `No ${props.noun}`}</div>}>
          {(item) => (
            <button class={`zs-item ${item.id === props.selectedId ? "active" : ""}`} aria-current={item.id === props.selectedId}
              onClick={() => props.onSelect(item.id)}>
              {props.nameOf(item)}
              <Show when={props.detailOf?.(item)}>{(detail) => <span class="zs-group">{detail()}</span>}</Show>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
