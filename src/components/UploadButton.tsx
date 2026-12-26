import ChevronDown from "lucide-solid/icons/chevron-down";
import Upload from "lucide-solid/icons/upload";
import { pickAndUpload, pickAndUploadFolder, type DropTarget } from "../dragdrop";
import MenuButton from "./MenuButton";

/** Uploads files or a folder. Without a target, the button is disabled. */
export default function UploadButton(props: { target: DropTarget | null }) {
  function upload(pick: (target: DropTarget) => Promise<void>) {
    if (props.target) void pick(props.target);
  }

  return (
    <MenuButton
      title="Upload files or a folder to this folder"
      disabled={!props.target}
      items={[
        { label: "Files…", onClick: () => upload(pickAndUpload) },
        { label: "Folder…", onClick: () => upload(pickAndUploadFolder) },
      ]}
    >
      <Upload size={13} /> Upload <ChevronDown size={12} />
    </MenuButton>
  );
}
