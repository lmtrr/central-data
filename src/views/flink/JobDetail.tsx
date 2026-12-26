import { For, Show } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import ExternalLink from "lucide-solid/icons/external-link";
import DataTable from "../../components/DataTable";
import MenuButton from "../../components/MenuButton";
import DetailHeader from "../../components/DetailHeader";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import { formatTime } from "../../format";
import { openLink } from "../../links";
import { APPS_STALE_MS, sparkQuery } from "../spark/query";
import { type FlinkJob, isActive, jobPage } from "./jobs";
import {
  CHECKPOINT_COLUMNS, type FlinkCheckpoints, type FlinkException, type FlinkVertex, lastCause, VERTEX_COLUMNS,
} from "./jobParts";

const DETAIL_TABS = ["Vertices", "Exceptions", "Checkpoints"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];

interface JobPaneProps { conn: () => Connection; job: FlinkJob }

function Vertices(props: JobPaneProps) {
  const vertices = sparkQuery<FlinkVertex[]>(props.conn, "flink.job.vertices", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  return (
    <DataTable
      tableKey={`flink-vertices:${props.conn().id}`}
      data={vertices.data() ?? []}
      columns={VERTEX_COLUMNS}
      rowKey={(v) => v.id}
      loading={vertices.loading()}
      error={vertices.error()}
      onRetry={vertices.reload}
      emptyText="No vertices"
    />
  );
}

function Exceptions(props: JobPaneProps) {
  const exceptions = sparkQuery<FlinkException[]>(props.conn, "flink.job.exceptions", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  return (
    <>
      <Show when={exceptions.error()}>
        <div class="error-banner"><span class="msg">{exceptions.error()}</span><button onClick={exceptions.reload}>Retry</button></div>
      </Show>
      <Show when={exceptions.data()}>
        {(list) => (
          <Show when={list().length > 0} fallback={<div class="nothing">This job has no exceptions.</div>}>
            <div class="console-text nowrap">
              <For each={list()}>
                {(e) => (
                  <>
                    <div class="console-note">{[formatTime(e.time), e.task].filter(Boolean).join(" · ")}</div>
                    <Show when={lastCause(e.stackTrace)}>
                      {(cause) => <aside class="note-failure"><strong>Cause</strong> <span>{cause()}</span></aside>}
                    </Show>
                    <pre class="hdfs-text">{e.stackTrace ?? e.name}</pre>
                  </>
                )}
              </For>
            </div>
          </Show>
        )}
      </Show>
    </>
  );
}

function Checkpoints(props: JobPaneProps) {
  const checkpoints = sparkQuery<FlinkCheckpoints>(props.conn, "flink.job.checkpoints", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  const counted = () => (checkpoints.data()?.completed ?? 0) + (checkpoints.data()?.failed ?? 0) > 0;
  return (
    <Show when={checkpoints.data()?.enabled !== false} fallback={<div class="nothing">This job has no checkpoints.</div>}>
      <Show when={checkpoints.data()}>
        {(data) => <div class="console-note">{`${data().completed} completed, ${data().failed} failed`}</div>}
      </Show>
      <DataTable
        tableKey={`flink-checkpoints:${props.conn().id}`}
        data={checkpoints.data()?.history ?? []}
        columns={CHECKPOINT_COLUMNS}
        rowKey={(c) => String(c.id)}
        loading={checkpoints.loading()}
        error={checkpoints.error()}
        onRetry={checkpoints.reload}
        emptyText={counted() ? "The server keeps no checkpoint history" : "No checkpoints yet"}
      />
    </Show>
  );
}

function SavepointButton(props: { onSavepoint: (stop: boolean) => void }) {
  return (
    <MenuButton items={[
      { label: "Make a Savepoint…", onClick: () => props.onSavepoint(false) },
      { label: "Stop with a Savepoint…", danger: true, onClick: () => props.onSavepoint(true) },
    ]}>
      Savepoint…
    </MenuButton>
  );
}

interface JobDetailProps extends JobPaneProps {
  url: string;
  tab: DetailTab;
  onTab: (tab: DetailTab) => void;
  onStop: () => void;
  onSavepoint: (stop: boolean) => void;
}

export function JobDetail(props: JobDetailProps) {
  return (
    <div class="pane">
      <DetailHeader name={props.job.name ?? props.job.id} id={props.job.id}>
        <button onClick={() => void openLink(jobPage(props.url, props.job))}>
          <ExternalLink size={13} /> Open in Flink
        </button>
        <Show when={isActive(props.job)}>
          <button class="danger" onClick={props.onStop}><CircleStop size={13} /> Stop job</button>
          <SavepointButton onSavepoint={props.onSavepoint} />
        </Show>
      </DetailHeader>
      <Tabs tabs={DETAIL_TABS} active={props.tab} onSelect={props.onTab} />
      <Show when={props.tab === "Vertices"}><Vertices conn={props.conn} job={props.job} /></Show>
      <Show when={props.tab === "Exceptions"}><Exceptions conn={props.conn} job={props.job} /></Show>
      <Show when={props.tab === "Checkpoints"}><Checkpoints conn={props.conn} job={props.job} /></Show>
    </div>
  );
}
