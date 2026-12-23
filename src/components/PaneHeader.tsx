import { Show, type JSX } from "solid-js";
import { CloseDetails } from "./DetailHeader";

export default function PaneHeader(props: { children?: JSX.Element; right?: JSX.Element; closable?: boolean }) {
  return (
    <div class="pane-header">
      <div class="pane-header-left">{props.children}</div>
      <div class="pane-header-right">{props.right}</div>
      <Show when={props.closable}><CloseDetails /></Show>
    </div>
  );
}
