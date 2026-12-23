import { createSignal, Show } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Upload from "lucide-solid/icons/upload";
import { pickAndUpload, pickAndUploadFolder, type DropTarget } from "../dragdrop";
import PopupMenu from "./PopupMenu";

/** Uploads files or a folder. Without a target, the button is disabled. */
export default function UploadButton(props: { target: DropTarget | null }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);

  function openMenu(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  function upload(pick: (target: DropTarget) => Promise<void>) {
    if (props.target) void pick(props.target);
  }

  return (
    <>
      <button
        title="Upload files or a folder to this folder"
        aria-haspopup="menu"
        disabled={!props.target}
        onClick={(e) => openMenu(e.currentTarget)}
      >
        <Upload size={13} /> Upload <ChevronDown size={12} />
      </button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={[
              { label: "Files…", onClick: () => upload(pickAndUpload) },
              { label: "Folder…", onClick: () => upload(pickAndUploadFolder) },
            ]}
          />
        )}
      </Show>
    </>
  );
}
