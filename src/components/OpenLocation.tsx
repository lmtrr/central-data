import { createMemo, createSignal, Show } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import { storagePlaces, type StoragePlace } from "../connections/location";
import { state } from "../store";
import { openFolder } from "../viewRequests";
import PopupMenu from "./PopupMenu";

/** Opens a folder such as s3://bucket/path in a connection that can show it. Without such a connection, there is no button. */
export default function OpenLocation(props: { location: string | null; label: string }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const places = createMemo(() => storagePlaces(props.location, state.connections));
  const open = (place: StoragePlace) => openFolder(place.conn, place.folder);

  function select(button: HTMLElement) {
    if (places().length === 1) return open(places()[0]);
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <Show when={places().length > 0}>
      <button onClick={(e) => select(e.currentTarget)}><FolderOpen size={13} /> {props.label}</button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={places().map((place) => ({ label: place.conn.name, onClick: () => open(place) }))}
          />
        )}
      </Show>
    </Show>
  );
}
