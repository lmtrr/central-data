import { createEffect, createSignal, on, Show } from "solid-js";
import { withoutColorCodes } from "../colorCodes";
import type { Connection } from "../connections/types";
import { connExtras } from "../connections/params";
import { isGzipName } from "../fileNames";
import { formatBytes } from "../format";
import { callSidecar } from "../sidecar";
import { reportError, reportInfo, trackLoading } from "../status";
import { sparkQuery } from "../views/spark/query";

const PART_BYTES = 65536;
const GZIP_READ_BYTES = 1024 * 1024;
const STALE_MS = 10_000;

interface TextPart {
  bytes: number;
  binary: boolean;
  text: string;
  /** Only the answer for a gzip file has this value. */
  truncated?: boolean;
}

interface Props {
  conn: () => Connection;
  // A method that takes offset and length, for example hdfs.read.
  method: string;
  name: string;
  target: Record<string, string>;
  size: number;
  // The start of a hint for content that this preview cannot show, for example "Download the file".
  otherWay: string;
}

/** Shows the start of a remote text file, and more of it on request. */
export default function RemoteTextPreview(props: Props) {
  const first = sparkQuery<TextPart>(props.conn, props.method, () => ({
    ...props.target, ...(isGzipName(props.name) ? { gzip: true, length: GZIP_READ_BYTES } : { length: PART_BYTES }),
  }), STALE_MS);
  // A new answer for the first part makes the other parts invalid, also when the first part is the same.
  const [more, setMore] = createSignal<TextPart[]>([]);
  const [loadingMore, setLoadingMore] = createSignal(false);
  createEffect(on(first.updatedAt, () => setMore([])));
  const parts = () => [first.data() ?? [], more()].flat();
  const shownBytes = () => parts().reduce((sum, part) => sum + part.bytes, 0);
  trackLoading(first.loading);

  async function showMore() {
    const start = first.updatedAt();
    setLoadingMore(true);
    try {
      const next = await callSidecar<TextPart>(props.method, {
        baseUrl: props.conn().url, ...connExtras(props.conn()), ...props.target, offset: shownBytes(), length: PART_BYTES,
      }, props.conn().id);
      if (start !== first.updatedAt()) return;
      if (next.binary) reportInfo(`The next part of the file is not text. ${props.otherWay} to see it.`);
      else setMore((list) => [...list, next]);
    } catch (e) {
      reportError(e);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <Show when={first.error()}>
        <div class="error-banner"><span class="msg">{first.error()}</span><button onClick={first.reload}>Retry</button></div>
      </Show>
      <Show when={first.data()}>
        {(start) => (
          <Show when={!start().binary} fallback={<div class="nothing">This is a binary file. {props.otherWay} to see its content.</div>}>
            <Show when={start().truncated}>
              <div class="console-note info">
                <span>The first {formatBytes(shownBytes())} of the decompressed file are shown. {props.otherWay} to see all of it.</span>
              </div>
            </Show>
            <Show when={start().truncated === undefined && props.size > shownBytes()}>
              <div class="console-note info">
                <span>The first {formatBytes(shownBytes())} of {formatBytes(props.size)} are shown.</span>
                <button disabled={loadingMore()} onClick={() => void showMore()}>{loadingMore() ? "Loading…" : "Show more"}</button>
              </div>
            </Show>
            <Show when={shownBytes() > 0} fallback={<div class="nothing">This file is empty.</div>}>
              <div class="console-text nowrap"><pre class="hdfs-text">{withoutColorCodes(parts().map((part) => part.text).join(""))}</pre></div>
            </Show>
          </Show>
        )}
      </Show>
    </>
  );
}
