import type { JSX } from "solid-js";
import X from "lucide-solid/icons/x";

export default function PanelHeader(props: { title?: string; close: () => void; children?: JSX.Element }) {
  return <div class="panel-header">
    {props.title && <strong>{props.title}</strong>}
    {props.children}
    <button class="icon-btn panel-close" title="Close" aria-label="Close" onClick={() => props.close()}><X /></button>
  </div>;
}
