import type { JSX } from "solid-js";

export default function PaneHeader(props: { children?: JSX.Element; right?: JSX.Element }) {
  return (
    <div class="pane-header">
      <div class="pane-header-left">{props.children}</div>
      <div class="pane-header-right">{props.right}</div>
    </div>
  );
}
