import { createMemo, createSignal, Show } from "solid-js";
import type { Connection } from "../connections/types";
import { state } from "../store";
import { openConnectionTab } from "../tabs";
import { requestAppSelection } from "../viewRequests";
import PopupMenu from "./PopupMenu";

/** Shows an application in a Spark History connection. Without such a connection, there is no button. */
export default function OpenInSpark(props: { appId: string }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const servers = createMemo(() => state.connections.filter((c) => c.type === "spark-history" && c.enabled !== false));

  function openIn(server: Connection) {
    requestAppSelection(server.id, props.appId);
    openConnectionTab(server);
  }

  function open(button: HTMLElement) {
    if (servers().length === 1) { openIn(servers()[0]); return; }
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <Show when={servers().length > 0}>
      <button onClick={(e) => open(e.currentTarget)}>Open in Spark</button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={servers().map((server) => ({ label: server.name, onClick: () => openIn(server) }))}
          />
        )}
      </Show>
    </Show>
  );
}
