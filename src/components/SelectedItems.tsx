import { Show } from "solid-js";
import { counted, formatBytes } from "../format";

/** Takes the place of the preview when more than one item is selected. */
export default function SelectedItems(props: { count: number; fileSizes: number[] }) {
  const size = () => formatBytes(props.fileSizes.reduce((sum, bytes) => sum + bytes, 0));
  return (
    <div class="pane">
      <div class="detail-header">
        <span class="app-name">{props.count} items selected</span>
        <Show when={props.fileSizes.length > 0}>
          <span class="app-id">{counted(props.fileSizes.length, "file")}, {size()}</span>
        </Show>
      </div>
    </div>
  );
}
