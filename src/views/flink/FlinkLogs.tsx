import { createMemo, createSignal, For, Show } from "solid-js";
import LogViewer from "../../components/LogViewer";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { logFileName } from "../../logFile";
import { callSidecar } from "../../sidecar";
import type { LogChunk } from "../../spark/logstate";
import { APPS_STALE_MS, sparkQuery } from "../spark/query";

// Older versions of Flink do not give the time.
interface FlinkLogFile { name: string; size: number; modifiedAt?: number | null }

const CLIENT_LOG = /-client-/;

/** Each restart of Flink in the same folder starts a new log, and the old logs stay. */
function currentLog(files: FlinkLogFile[]): string | undefined {
  const logs = files.filter((f) => f.size > 0 && f.name.endsWith(".log"));
  const ofServer = logs.filter((f) => !CLIENT_LOG.test(f.name));
  return (ofServer.length ? ofServer : logs).sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0))[0]?.name;
}

// The JobManager has no ID in the log requests.
export const JOB_MANAGER = "";

interface Props {
  conn: () => Connection;
  taskManagerIds: string[];
  chosenManager: string;
  onManager: (id: string) => void;
}

export default function FlinkLogs(props: Props) {
  const [chosenFile, setChosenFile] = createSignal<string | null>(null);
  const manager = () => (props.taskManagerIds.includes(props.chosenManager) ? props.chosenManager : JOB_MANAGER);
  const place = () => (manager() === JOB_MANAGER ? {} : { taskManagerId: manager() });
  const files = sparkQuery<FlinkLogFile[]>(props.conn, "flink.log.files", place, APPS_STALE_MS);
  const names = () => files.data()?.map((f) => f.name) ?? [];
  const file = () => {
    if (names().includes(chosenFile() ?? "")) return chosenFile();
    return currentLog(files.data() ?? []) ?? names()[0] ?? null;
  };
  const target = createMemo(() => (file() === null ? null : `${manager()}|${file()}`));

  return (
    <>
      <Show when={files.error()}>
        <div class="error-banner"><span class="msg">{files.error()}</span><button onClick={files.reload}>Retry</button></div>
      </Show>
      <LogViewer
        target={target}
        pending={files.loading() || !!files.error()}
        fileName={() => logFileName("flink", manager() || "jobmanager", file())}
        reader={() => {
          const { id, url } = props.conn();
          const params = { baseUrl: url, ...connExtras(props.conn()), ...place(), file: file() };
          return (range) => callSidecar<LogChunk>("flink.log", { ...params, ...range }, id);
        }}
        unavailable={files.data()?.length === 0 ? "Flink has no log files here. Its logs can go to the console of the container." : undefined}
        controls={
          <>
            <select aria-label="Log source" value={manager()} onChange={(e) => props.onManager(e.currentTarget.value)}>
              <option value={JOB_MANAGER}>JobManager</option>
              <For each={props.taskManagerIds}>{(id) => <option value={id}>{`Task manager ${id}`}</option>}</For>
            </select>
            <Show when={names().length > 0}>
              <select aria-label="Log file" value={file() ?? ""} onChange={(e) => setChosenFile(e.currentTarget.value)}>
                <For each={names()}>{(name) => <option value={name}>{name}</option>}</For>
              </select>
            </Show>
          </>
        }
      />
    </>
  );
}
