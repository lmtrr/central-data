import { createMemo, createSignal, For, type Signal } from "solid-js";
import LogViewer from "../../components/LogViewer";
import { connExtras, sparkLogServers } from "../../connections/params";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { logFileName } from "../../logFile";
import { callSidecar } from "../../sidecar";
import type { LogChunk } from "../../spark/logstate";
import type { ExecutorSummary } from "../../spark/types";
import { hasLog } from "./common";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";

interface Props {
  conn: () => Connection;
  app: SparkApplication;
  /** The ID of the executor to show. The first executor with a log is the default. */
  executor?: Signal<string | null>;
}

export default function ConsolePane(props: Props) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors",
    () => appParams(props.app), () => appDetailStaleMs(props.app));
  const withLogs = createMemo(() =>
    (executors.data() ?? []).filter(hasLog),
  );
  const [executorId, setExecutorId] = props.executor ?? createSignal<string | null>(null);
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
      fileName={() => logFileName(props.app.id, effectiveExecutor(), logType())}
      reader={() => {
        const { id, url } = props.conn();
        const params = {
          baseUrl: url,
          ...connExtras(props.conn()),
          ...sparkLogServers(props.conn()),
          ...appParams(props.app),
          executorId: effectiveExecutor(),
          logType: logType(),
        };
        return (range) => callSidecar<LogChunk>("spark.logs", { ...params, ...range }, id);
      }}
      pending={executors.loading()}
      unavailable={executors.data() && withLogs().length === 0 ? "Spark gives no log addresses for this application." : undefined}
      controls={
        <>
          <select aria-label="Executor" value={effectiveExecutor() ?? ""} onChange={(e) => setExecutorId(e.currentTarget.value)}>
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
