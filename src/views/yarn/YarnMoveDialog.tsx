import { createMemo, createSignal, For, Show } from "solid-js";
import RequestDialog from "../../components/RequestDialog";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "../spark/query";

const shortName = (path: string) => path.slice(path.lastIndexOf(".") + 1);

interface Props {
  conn: Connection;
  app: { id: string; name?: string | null; queue?: string | null };
  onClose: () => void;
}

export default function YarnMoveDialog(props: Props) {
  const scheduler = sparkQuery<{ queues: { path: string }[] }>(() => props.conn, "yarn.scheduler", () => ({}), APPS_STALE_MS);
  // Old versions of YARN give and accept only the last part of the path.
  const usesPaths = () => (props.app.queue ?? "").includes(".");
  const nameOf = (path: string) => (usesPaths() ? path : shortName(path));
  const targets = createMemo(() => {
    const paths = (scheduler.data()?.queues ?? []).map((queue) => queue.path);
    return paths.filter((path) => nameOf(path) !== props.app.queue && !paths.some((other) => other.startsWith(`${path}.`)));
  });
  const [chosen, setChosen] = createSignal<string | null>(null);
  const target = () => chosen() ?? targets()[0];

  async function move() {
    const { conn, app } = props;
    const path = target();
    try {
      await runTask(`Moving ${app.id}…`, () => callSidecar(
        "yarn.application.move", { baseUrl: conn.url, ...connExtras(conn), appId: app.id, queue: nameOf(path) }, conn.id));
      reportSuccess(`Moved ${app.id} to the queue ${path}`);
    } finally {
      invalidateConnection(conn.id);
    }
  }

  return (
    <RequestDialog label="Move to queue" title={`Move "${props.app.name || props.app.id}" to a different queue`} action="Move" activeAction="Moving…"
      canSend={!!target()} send={move} error={scheduler.error()} onClose={props.onClose}>
      <p class="dialog-message">
        The application is in the queue {props.app.queue || "—"}. It keeps its containers and continues in the new queue.
      </p>
      <Show when={targets().length > 0} fallback={
        <Show when={!scheduler.error()}>
          <p class="dialog-message">{scheduler.loading() ? "Loading the queues…" : "The cluster has no other queue."}</p>
        </Show>
      }>
        <label class="cf-row">
          <span class="cf-label">New queue</span>
          <span class="cf-field">
            <select value={target()} onChange={(e) => setChosen(e.currentTarget.value)}>
              <For each={targets()}>{(path) => <option value={path}>{path}</option>}</For>
            </select>
          </span>
        </label>
      </Show>
    </RequestDialog>
  );
}
