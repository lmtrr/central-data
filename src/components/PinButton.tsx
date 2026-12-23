import { createMemo } from "solid-js";
import Pin from "lucide-solid/icons/pin";
import { isPinned, togglePin } from "../pinnedFolders";

/** Pins or unpins a folder. Without a folder, the button is disabled. */
export default function PinButton(props: { connId: string; folder: string | null }) {
  // A read of the prop in a click handler can make a memo that is never disposed.
  const folder = createMemo(() => props.folder);
  const pinned = () => {
    const path = folder();
    return path !== null && isPinned(props.connId, path);
  };

  function toggle() {
    const path = folder();
    if (path !== null) togglePin(props.connId, path);
  }

  return (
    <button
      class="icon-btn"
      classList={{ active: pinned() }}
      aria-pressed={pinned()}
      title={pinned() ? "Unpin this folder" : "Pin this folder"}
      disabled={folder() === null}
      onClick={toggle}
    >
      <Pin />
    </button>
  );
}
