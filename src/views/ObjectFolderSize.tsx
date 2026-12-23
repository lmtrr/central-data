import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { formatBytes, formatTime } from "../format";
import { callSidecar } from "../sidecar";
import { objectStore } from "./objectStores";

interface FolderSize { objects: number; bytes: number; lastModified: string | null; nextToken: string | null }

type Status = "idle" | "running" | "stopped" | "failed" | "done";

const EMPTY: FolderSize = { objects: 0, bytes: 0, lastModified: null, nextToken: null };

const PARTIAL_NOTE = "The calculation is not complete. These values are partial.";

const NOTES: Record<Exclude<Status, "idle">, string | null> = {
  running: "The calculation is in progress. The table shows the values so far.",
  stopped: PARTIAL_NOTE,
  failed: PARTIAL_NOTE,
  done: null,
};

const idleNote = (service: string) =>
  `To calculate the size, ${service} lists all objects of the folder. A large folder can need many requests. ${service} can charge for list requests.`;

function newest(a: string | null, b: string | null): string | null {
  if (!a || !b) return a ?? b;
  return Date.parse(a) > Date.parse(b) ? a : b;
}

function addPart(total: FolderSize, part: FolderSize): FolderSize {
  return {
    objects: total.objects + part.objects,
    bytes: total.bytes + part.bytes,
    lastModified: newest(total.lastModified, part.lastModified),
    nextToken: part.nextToken,
  };
}

export default function ObjectFolderSize(props: { conn: () => Connection; prefix: string }) {
  const [status, setStatus] = createSignal<Status>("idle");
  const [total, setTotal] = createSignal(EMPTY);
  const [error, setError] = createSignal("");
  const running = () => status() === "running";
  // An answer counts only for the run that asked for it.
  let run = 0;

  function stop() {
    run += 1;
    setStatus("stopped");
  }
  onCleanup(stop);

  const note = () => {
    const current = status();
    return current === "idle" ? idleNote(objectStore(props.conn().type).name) : NOTES[current];
  };

  const rows = (): [string, string][] => [
    ["Objects", String(total().objects)],
    ["Size", formatBytes(total().bytes)],
    ["Last modified", formatTime(total().lastModified)],
  ];

  function nextPart(): Promise<FolderSize> {
    const token = total().nextToken;
    return callSidecar<FolderSize>(
      `${props.conn().type}.folderSize`,
      { ...connExtras(props.conn()), prefix: props.prefix, ...(token ? { continuationToken: token } : {}) },
      props.conn().id,
    );
  }

  async function calculate() {
    const current = ++run;
    setStatus("running");
    try {
      do {
        const part = await nextPart();
        if (current !== run) return;
        setTotal((sum) => addPart(sum, part));
      } while (total().nextToken);
      setStatus("done");
    } catch (e) {
      if (current !== run) return;
      setError(String(e));
      setStatus("failed");
    }
  }

  return (
    <div class="kv-grid" style={{ flex: 1 }}>
      <Show when={status() === "failed"}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={() => void calculate()}>Continue</button></div>
      </Show>
      <Show when={note()}>
        {(text) => (
          <div class="console-note info">
            <span>{text()}</span>
            <Show when={status() === "idle"}><button onClick={() => void calculate()}>Calculate Size</button></Show>
            <Show when={running()}><button onClick={stop}>Stop</button></Show>
            <Show when={status() === "stopped"}><button onClick={() => void calculate()}>Continue</button></Show>
          </div>
        )}
      </Show>
      <Show when={status() !== "idle"}>
        <table>
          <For each={rows()}>{([k, v]) => <tr><td class="k">{k}</td><td>{v}</td></tr>}</For>
        </table>
      </Show>
    </div>
  );
}
