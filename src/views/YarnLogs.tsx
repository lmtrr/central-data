import { createMemo, createSignal, For, Show } from "solid-js";
import ExternalLink from "lucide-solid/icons/external-link";
import LogViewer from "../components/LogViewer";
import RetryNote from "../components/RetryNote";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { isLogsUnavailable } from "../errorText";
import { openLink } from "../links";
import { callSidecar } from "../sidecar";
import type { LogChunk } from "../spark/logstate";
import { APPS_STALE_MS, sparkQuery } from "./spark/query";

export interface YarnAttempt {
  id: number;
  appAttemptId?: string | null;
  containerId?: string | null;
  nodeId?: string | null;
  startTime?: number;
  finishedTime?: number;
  logsLink?: string | null;
}

interface YarnContainer { id: string; nodeId?: string | null; logUrl?: string | null }
interface YarnLogFiles { source: "NODE" | "HISTORY"; files: { name: string; size: number }[] }

// These files usually have the output of the program. YARN also lists its own launch files.
const OUTPUT_FILES = ["stderr", "stdout", "syslog"];

/** The address of the NodeManager. Old versions of YARN give a link without "http:". */
export function nodeAddress(link: string | null | undefined): string | undefined {
  if (!link) return undefined;
  try {
    return new URL(link.startsWith("//") ? `http:${link}` : link).origin;
  } catch {
    return undefined;
  }
}

export default function YarnLogs(props: { conn: () => Connection; appId: string; active: boolean }) {
  const [containerId, setContainerId] = createSignal<string | null>(null);
  const [file, setFile] = createSignal<string | null>(null);
  const attempts = sparkQuery<YarnAttempt[]>(
    props.conn, "yarn.application.attempts", () => ({ appId: props.appId }), APPS_STALE_MS);
  const attemptId = () => attempts.data()?.at(-1)?.appAttemptId;
  const readsContainers = () => props.active && !!attemptId();
  const running = sparkQuery<YarnContainer[]>(
    props.conn, "yarn.containers", () => ({ attemptId: attemptId() }), APPS_STALE_MS, readsContainers);

  const containers = createMemo(() => {
    const masters = (attempts.data() ?? []).filter((a) => a.containerId).reverse()
      .map((a) => ({ id: a.containerId!, label: `Application master, attempt ${a.id}`, link: a.logsLink }));
    const others = (running.data() ?? []).filter((c) => !masters.some((m) => m.id === c.id))
      .map((c) => ({ id: c.id, label: `Container ${Number(c.id.split("_").at(-1))} on ${c.nodeId}`, link: c.logUrl }));
    return [...masters, ...others];
  });
  const container = createMemo(() => containers().find((c) => c.id === containerId()) ?? containers()[0]);
  const place = () => ({
    containerId: container()?.id, nodeUrl: nodeAddress(container()?.link), historyUrl: props.conn().jobHistoryUrl,
  });
  const files = sparkQuery<YarnLogFiles>(props.conn, "yarn.log.files", place, APPS_STALE_MS, () => !!container());
  const names = () => files.data()?.files.map((f) => f.name) ?? [];
  const currentFile = () => {
    if (names().includes(file() ?? "")) return file();
    const filled = files.data()?.files.filter((f) => f.size > 0).map((f) => f.name) ?? [];
    return OUTPUT_FILES.find((name) => filled.includes(name)) ?? names()[0] ?? null;
  };
  const target = createMemo(() => {
    const name = currentFile();
    return name === null ? null : `${container()?.id}|${files.data()?.source}|${name}`;
  });
  const filesUnavailable = () => isLogsUnavailable(files.reason());
  const error = () =>
    attempts.error() ?? (readsContainers() ? running.error() : null) ?? (filesUnavailable() ? null : files.error());

  function retry() {
    attempts.reload();
    if (readsContainers()) running.reload();
    files.reload();
  }

  return (
    <>
      <Show when={error()}>
        <div class="error-banner">
          <span class="msg">{error()}</span>
          <button onClick={retry}>Retry</button>
        </div>
      </Show>
      <Show when={filesUnavailable()}>
        <RetryNote text={files.error() ?? ""} onRetry={retry} />
      </Show>
      <LogViewer
        target={target}
        read={(range) => callSidecar<LogChunk>("yarn.log", {
          ...connExtras(props.conn()), ...place(), source: files.data()?.source, file: currentFile(), ...range,
        }, props.conn().id)}
        controls={
          <>
            <select aria-label="Container" value={container()?.id ?? ""} onChange={(e) => setContainerId(e.currentTarget.value)}>
              <For each={containers()}>{(c) => <option value={c.id}>{c.label}</option>}</For>
            </select>
            <select aria-label="Log file" value={currentFile() ?? ""} onChange={(e) => setFile(e.currentTarget.value)}>
              <For each={names()}>{(name) => <option value={name}>{name}</option>}</For>
            </select>
            <Show when={container()?.link}>
              {(link) => (
                <button class="icon-btn" title="Open in Browser" onClick={() => void openLink(link())}><ExternalLink /></button>
              )}
            </Show>
          </>
        }
      />
    </>
  );
}
