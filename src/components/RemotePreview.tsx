import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection, FileSystemType, ObjectStoreType } from "../connections/types";
import { isTextTableName, opensAsTable } from "../fileNames";
import { sparkQuery } from "../views/spark/query";
import PreviewTable, { type PreviewResult } from "./PreviewTable";
import RemoteTextPreview from "./RemoteTextPreview";

const ROW_LIMITS = [200, 1000, 5000];
const STALE_MS = 10_000;
// The arrow keys change the selection fast. The preview waits until the selection stays the same.
const PREVIEW_DELAY_MS = 250;
const KINDS = ["Table", "Text"] as const;

type Service = FileSystemType | ObjectStoreType;

interface Props {
  conn: () => Connection;
  service: Service;
  name: string;
  target: Record<string, string>;
  size: number;
}

/** The start of a hint for content that the preview cannot show. */
const otherWay = (service: Service) => (service === "local" ? "Open the file in a different app" : "Download the file");

function TablePreview(props: Props) {
  const [step, setStep] = createSignal(0);
  const preview = sparkQuery<PreviewResult>(
    props.conn, `${props.service}.preview`, () => ({ ...props.target, limit: ROW_LIMITS[step()] }), STALE_MS);
  // The rows stay while a longer preview loads.
  const shown = createMemo<PreviewResult | null>((previous) => preview.data() ?? previous, null);
  const rowCount = () => shown()?.rows?.length ?? 0;
  const loadingMore = () => preview.loading() && shown() !== null;
  const isPartial = () => rowCount() >= ROW_LIMITS[step()] || loadingMore();
  const isLastStep = () => step() === ROW_LIMITS.length - 1 && !loadingMore();
  return (
    <>
      <Show when={isPartial()}>
        <div class="console-note info">
          <span>The first {rowCount().toLocaleString()} rows are shown.{isLastStep() ? ` ${otherWay(props.service)} to see all rows.` : ""}</span>
          <Show when={!isLastStep()}>
            <button disabled={loadingMore()} onClick={() => setStep((s) => s + 1)}>{loadingMore() ? "Loading…" : "Show more"}</button>
          </Show>
        </div>
      </Show>
      <PreviewTable
        tableKey={`${props.service}-preview:${props.conn().id}`}
        preview={shown()}
        loading={preview.loading() && shown() === null}
        error={preview.error()}
        onRetry={preview.reload}
      />
    </>
  );
}

/** Shows a file as a table or as text after a short time. Mount it again for a different file. */
export default function RemotePreview(props: Props) {
  const [settled, setSettled] = createSignal(false);
  const timer = setTimeout(() => setSettled(true), PREVIEW_DELAY_MS);
  onCleanup(() => clearTimeout(timer));
  return <Show when={settled()}><FilePreview {...props} /></Show>;
}

function FilePreview(props: Props) {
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
        fallback={
          <RemoteTextPreview
            conn={props.conn} method={`${props.service}.read`} name={props.name} target={props.target} size={props.size}
            otherWay={otherWay(props.service)}
          />
        }
      >
        <TablePreview {...props} />
      </Show>
    </>
  );
}
