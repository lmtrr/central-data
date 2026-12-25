import { createMemo, createSignal, For } from "solid-js";
import LogViewer from "../../components/LogViewer";
import { connExtras, sparkLogServers } from "../../connections/params";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { callSidecar } from "../../sidecar";
import type { LogChunk } from "../../spark/logstate";
import type { ExecutorSummary } from "../../spark/types";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";

interface Props {
  conn: () => Connection;
  app: SparkApplication;
}

export default function ConsolePane(props: Props) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors",
    () => appParams(props.app), () => appDetailStaleMs(props.app));
  const withLogs = createMemo(() =>
    (executors.data() ?? []).filter((e) => e.executorLogs && Object.keys(e.executorLogs).length > 0),
  );
  const [executorId, setExecutorId] = createSignal<string | null>(null);
  const [logType, setLogType] = createSignal<"stdout" | "stderr">("stderr");

  const effectiveExecutor = () => {
    const list = withLogs();
    const chosen = executorId();
    return list.some((e) => e.id === chosen) ? chosen : list[0]?.id ?? null;
  };
  const target = createMemo(() => {
    const id = effectiveExecutor();
    return id == null ? null : `${props.app.id}|${id}|${logType()}`;
  });

  return (
    <LogViewer
      target={target}
      read={(range) => callSidecar<LogChunk>("spark.logs", {
        baseUrl: props.conn().url,
        ...connExtras(props.conn()),
        ...sparkLogServers(props.conn()),
        ...appParams(props.app),
        executorId: effectiveExecutor(),
        logType: logType(),
        ...range,
      }, props.conn().id)}
      unavailable={effectiveExecutor() === "driver" ? "Driver logs are not available for client-mode apps" : undefined}
      controls={
        <>
          <select value={effectiveExecutor() ?? ""} onChange={(e) => setExecutorId(e.currentTarget.value)}>
            <For each={withLogs()}>
              {(e) => <option value={e.id}>{e.id === "driver" ? "Driver" : `Executor ${e.id}`}</option>}
            </For>
          </select>
          <div class="segmented">
            <button class={logType() === "stdout" ? "active" : ""} onClick={() => setLogType("stdout")}>stdout</button>
            <button class={logType() === "stderr" ? "active" : ""} onClick={() => setLogType("stderr")}>stderr</button>
          </div>
        </>
      }
    />
  );
}
