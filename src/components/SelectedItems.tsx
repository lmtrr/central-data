import { counted, formatBytes } from "../format";
import DetailHeader from "./DetailHeader";

/** Takes the place of the preview when more than one item is selected. */
export default function SelectedItems(props: { count: number; fileSizes: number[] }) {
  const files = () => {
    if (props.fileSizes.length === 0) return undefined;
    const size = props.fileSizes.reduce((sum, bytes) => sum + bytes, 0);
    return `${counted(props.fileSizes.length, "file")}, ${formatBytes(size)}`;
  };
  return (
    <div class="pane">
      <DetailHeader name={`${props.count} items selected`} note={files()} />
    </div>
  );
}
