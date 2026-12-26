import { createMemo, createSignal, For, Show } from "solid-js";
import ExternalLink from "lucide-solid/icons/external-link";
import LogViewer from "../../components/LogViewer";
import RetryNote from "../../components/RetryNote";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { isLogsUnavailable } from "../../errorText";
import { logFileName } from "../../logFile";
import { openLink } from "../../links";
import { callSidecar } from "../../sidecar";
import type { LogChunk } from "../../spark/logstate";
import { APPS_STALE_MS, cachedQuery, sparkQuery } from "../spark/query";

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
function nodeAddress(link: string | null | undefined): string | undefined {
  if (!link) return undefined;
  try {
    return new URL(link.startsWith("//") ? `http:${link}` : link).origin;
  } catch {
    return undefined;
  }
}

export default function YarnLogs(props: { conn: () => Connection; appId: string; user?: string | null; active: boolean }) {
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
      .map((a) => ({ id: a.containerId!, label: `Application master, attempt ${a.id}`, link: a.logsLink, nodeId: a.nodeId }));
    // The query keeps the containers of the last application until the attempts of the next one arrive.
    const others = ((readsContainers() && running.data()) || []).filter((c) => !masters.some((m) => m.id === c.id))
      .map((c) => ({ id: c.id, label: `Container ${Number(c.id.split("_").at(-1))} on ${c.nodeId}`, link: c.logUrl, nodeId: c.nodeId }));
    return [...masters, ...others];
  });
  const container = createMemo(() => containers().find((c) => c.id === containerId()) ?? containers()[0]);
  const place = () => ({
    containerId: container()?.id, nodeUrl: nodeAddress(container()?.link), historyUrl: props.conn().jobHistoryUrl,
    nodeId: container()?.nodeId, logUser: props.user,
  });
  const files = cachedQuery(() => [props.conn().id, "yarn.log.files", place()], readFiles, APPS_STALE_MS, () => !!container());
  async function readFiles() {
    const from = place();
    const conn = props.conn();
    const found = await callSidecar<YarnLogFiles>("yarn.log.files", { baseUrl: conn.url, ...connExtras(conn), ...from }, conn.id);
    return { ...found, containerId: from.containerId };
  }
  // The query keeps the files of the last container for a moment after a change.
  const shownFiles = () => {
    const found = files.data();
    return found?.containerId === container()?.id ? found : null;
  };
  const names = () => shownFiles()?.files.map((f) => f.name) ?? [];
  const currentFile = () => {
    if (names().includes(file() ?? "")) return file();
    const filled = shownFiles()?.files.filter((f) => f.size > 0).map((f) => f.name) ?? [];
    return OUTPUT_FILES.find((name) => filled.includes(name)) ?? names()[0] ?? null;
  };
  const target = createMemo(() => {
    const name = currentFile();
    return name === null ? null : `${container()?.id}|${shownFiles()?.source}|${name}`;
  });
  const filesUnavailable = () => isLogsUnavailable(files.reason());
  const error = () =>
    attempts.error() ?? (readsContainers() ? running.error() : null) ?? (filesUnavailable() ? null : files.error());
  const hasNoContainer = () => !!attempts.data() && !containers().length && !(readsContainers() && running.loading()) && !error();

  const isPending = () => attempts.loading() || files.loading() || (!container() && readsContainers() && running.loading());

  function retry() {
    attempts.reload();
    if (readsContainers()) running.reload();
    if (container()) files.reload();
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
      <Show when={!hasNoContainer()} fallback={<RetryNote text="This application has no containers, so it has no logs." onRetry={retry} />}>
        <LogViewer
          target={target}
          pending={isPending() || !!error() || filesUnavailable()}
          fileName={() => logFileName(container()?.id, currentFile())}
          reader={() => {
            const { id } = props.conn();
            const params = { ...connExtras(props.conn()), ...place(), source: shownFiles()?.source, file: currentFile() };
            return (range) => callSidecar<LogChunk>("yarn.log", { ...params, ...range }, id);
          }}
          controls={
            <>
              <select aria-label="Container" value={container()?.id ?? ""} onChange={(e) => setContainerId(e.currentTarget.value)}>
                <For each={containers()}>{(c) => <option value={c.id}>{c.label}</option>}</For>
              </select>
              <Show when={names().length > 0}>
                <select aria-label="Log file" value={currentFile() ?? ""} onChange={(e) => setFile(e.currentTarget.value)}>
                  <For each={names()}>{(name) => <option value={name}>{name}</option>}</For>
                </select>
              </Show>
              <Show when={container()?.link}>
                {(link) => (
                  <button class="icon-btn" title="Open in Browser" onClick={() => void openLink(link())}><ExternalLink /></button>
                )}
              </Show>
            </>
          }
        />
      </Show>
    </>
  );
}
