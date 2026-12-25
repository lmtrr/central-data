import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { tunnelTarget } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { reportError } from "../../status";
import { connectionById } from "../../store";
import { savesEnded } from "../../zeppelin/runningSaves";

export type Tunnels = ReturnType<typeof createTunnels>;

/** The SSH tunnels of the connections. */
export function createTunnels() {
  const [hosts, setHosts] = createSignal<Record<string, string>>({});

  function ensure(conn: Connection) {
    const { tunnel } = conn;
    if (conn.enabled === false || !tunnel) return;
    const target = tunnelTarget(conn);
    if (!target) return;
    void invoke<number>("tunnel_open", {
      connectionId: conn.id,
      sshHost: tunnel.sshHost,
      remoteHost: target.host,
      remotePort: target.port,
    })
      .then(() => setHosts((all) => ({ ...all, [conn.id]: tunnel.sshHost })))
      .catch((e) => reportError(`SSH tunnel: ${String(e)}`));
  }

  function close(id: string) {
    void invoke("tunnel_close", { connectionId: id }).catch(() => {});
    setHosts(({ [id]: _closed, ...others }) => others);
  }

  /** A view sends its last save when it closes. That save needs the tunnel, or opens it again. */
  async function closeUnused(id: string) {
    await savesEnded(id);
    const conn = connectionById(id);
    if (conn && conn.enabled !== false) return;
    close(id);
  }

  return { ensure, close, closeUnused, host: (id: string): string | undefined => hosts()[id] };
}
