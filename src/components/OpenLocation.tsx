import { createMemo, Show } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import { storagePlaces } from "../connections/location";
import { state } from "../store";
import { openFolder } from "../viewRequests";
import MenuButton from "./MenuButton";

/** Opens a folder such as s3://bucket/path in a connection that can show it. Without such a connection, there is no button. */
export default function OpenLocation(props: { location: string | null; label: string }) {
  const places = createMemo(() => storagePlaces(props.location, state.connections));

  return (
    <Show when={places().length > 0}>
      <MenuButton direct items={places().map(({ conn, folder }) => ({ label: conn.name, onClick: () => openFolder(conn, folder) }))}>
        <FolderOpen size={13} /> {props.label}
      </MenuButton>
    </Show>
  );
}
