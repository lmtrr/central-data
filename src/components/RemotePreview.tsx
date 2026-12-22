import { createSignal, For, Show } from "solid-js";
import type { Connection } from "../connections/types";
import { isTextTableName, opensAsTable } from "../fileNames";
import { sparkQuery } from "../views/spark/query";
import PreviewTable, { type PreviewResult } from "./PreviewTable";
import RemoteTextPreview from "./RemoteTextPreview";

const TABLE_PREVIEW_ROWS = 200;
const STALE_MS = 10_000;
const KINDS = ["Table", "Text"] as const;

interface Props {
  conn: () => Connection;
  service: "hdfs" | "s3";
  name: string;
  target: Record<string, string>;
  size: number;
}

function TablePreview(props: Props) {
  const preview = sparkQuery<PreviewResult>(
    props.conn, `${props.service}.preview`, () => ({ ...props.target, limit: TABLE_PREVIEW_ROWS }), STALE_MS);
  return (
    <PreviewTable
      tableKey={`${props.service}-preview:${props.conn().id}`}
      preview={preview.data()}
      loading={preview.loading()}
      error={preview.error()}
      onRetry={preview.reload}
    />
  );
}

/** Shows a remote file as a table or as text. Mount it again for a different file. */
export default function RemotePreview(props: Props) {
  const [kind, setKind] = createSignal<(typeof KINDS)[number]>(opensAsTable(props.name) ? "Table" : "Text");
  return (
    <>
      <Show when={isTextTableName(props.name)}>
        <div class="toolbar">
          <div class="segmented">
            <For each={KINDS}>
              {(k) => <button class={kind() === k ? "active" : ""} aria-pressed={kind() === k} onClick={() => setKind(k)}>{k}</button>}
            </For>
          </div>
        </div>
      </Show>
      <Show
        when={kind() === "Table"}
        fallback={<RemoteTextPreview conn={props.conn} method={`${props.service}.read`} name={props.name} target={props.target} size={props.size} />}
      >
        <TablePreview {...props} />
      </Show>
    </>
  );
}
