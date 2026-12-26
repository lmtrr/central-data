import { createMemo, Show } from "solid-js";
import type { Connection } from "../connections/types";
import { state } from "../store";
import { openConnectionTab } from "../tabs";
import { requestAppSelection } from "../viewRequests";
import MenuButton from "./MenuButton";

/** Shows an application in a Spark History connection. Without such a connection, there is no button. */
export default function OpenInSpark(props: { appId: string }) {
  const servers = createMemo(() => state.connections.filter((c) => c.type === "spark-history" && c.enabled !== false));

  function openIn(server: Connection) {
    requestAppSelection(server.id, props.appId);
    openConnectionTab(server);
  }

  return (
    <Show when={servers().length > 0}>
      <MenuButton direct items={servers().map((server) => ({ label: server.name, onClick: () => openIn(server) }))}>
        Open in Spark
      </MenuButton>
    </Show>
  );
}
