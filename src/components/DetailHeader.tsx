import { Show, type JSX } from "solid-js";
import X from "lucide-solid/icons/x";
import { useClosePane } from "./SplitPane";

/** Clears the selection of the split pane that the button is in. */
export function CloseDetails() {
  const close = useClosePane();
  return (
    <Show when={close}>
      {/* The table keeps the focus on a click. */}
      <button class="icon-btn" title="Close details" aria-label="Close details" onMouseDown={(e) => e.preventDefault()} onClick={() => close?.()}>
        <X size={13} />
      </button>
    </Show>
  );
}

export default function DetailHeader(props: { name: JSX.Element; id?: JSX.Element; note?: string; children?: JSX.Element }) {
  return (
    <div class="detail-header">
      <span class="app-name">{props.name}</span>
      <Show when={props.id}><span class="app-id">{props.id}</span></Show>
      <Show when={props.note}><span class="app-note">{props.note}</span></Show>
      <span class="detail-actions">{props.children}</span>
      <CloseDetails />
    </div>
  );
}
