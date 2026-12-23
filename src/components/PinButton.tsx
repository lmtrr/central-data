import Pin from "lucide-solid/icons/pin";
import { isPinned, togglePin } from "../pinnedFolders";

/** Pins or unpins a folder. Without a folder, the button is disabled. */
export default function PinButton(props: { connId: string; folder: string | null }) {
  const pinned = () => props.folder !== null && isPinned(props.connId, props.folder);

  function toggle() {
    if (props.folder !== null) togglePin(props.connId, props.folder);
  }

  return (
    <button
      class="icon-btn"
      classList={{ active: pinned() }}
      aria-pressed={pinned()}
      title={pinned() ? "Unpin this folder" : "Pin this folder"}
      disabled={props.folder === null}
      onClick={toggle}
    >
      <Pin />
    </button>
  );
}
