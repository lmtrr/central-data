import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import FilterInput from "../../components/FilterInput";
import DataTable, { type Col } from "../../components/DataTable";
import SplitPane from "../../components/SplitPane";
import PaneHeader from "../../components/PaneHeader";
import Tabs from "../../components/Tabs";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import { LABELS } from "../../spark/labels";
import { counted, elapsed } from "../../format";
import { tasksToRun, type JobData, type StageData } from "../../spark/types";
import type { DagResult } from "../../spark/dag";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import DagView from "./DagView";
import { type PaneProps, reportCount, runningCount } from "./common";
import { forgetMissingRow } from "../missingRow";
import FailureReason from "./FailureReason";
import { STAGE_COLUMNS, stageKey } from "./stageColumns";

const JOB_COLUMNS: Col<JobData>[] = [
  { id: "id", header: LABELS.job.id, kind: "number", accessor: (j) => j.id, width: 70 },
  { id: "status", header: LABELS.job.status, kind: "status", accessor: (j) => j.status, width: 110 },
  { id: "name", header: LABELS.job.name, accessor: (j) => j.name, width: 320, flexible: true },
  { id: "description", header: LABELS.job.description, accessor: (j) => j.description, width: 200 },
  { id: "submissionTime", header: LABELS.job.submissionTime, kind: "date", accessor: (j) => j.submissionTime, width: 170 },
  {
    id: "tasks", header: LABELS.job.tasks, kind: "progress",
    accessor: (j) => j.numCompletedTasks, progressTotal: tasksToRun, width: 140,
  },
  {
    id: "duration", header: LABELS.job.duration, kind: "duration", width: 100,
    accessor: (j) => elapsed(j.submissionTime, j.completionTime, j.status === "RUNNING"),
  },
];

export default function JobsPane(props: PaneProps) {
  const jobs = sparkQuery<JobData[]>(props.conn, "spark.jobs", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const stages = sparkQuery<StageData[]>(props.conn, "spark.stages", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const selected = createMemo(() => (jobs.data() ?? []).find((j) => j.id === selectedId()) ?? null);
  forgetMissingRow({ list: jobs.data, selectedId, row: selected, clear: () => setSelectedId(null) });
  const [rightTab, setRightTab] = createSignal("Stages");
  const [jobFilter, setJobFilter] = createSignal("");
  createEffect(() => {
    const id = props.jumpTo?.();
    if (id == null || !(jobs.data() ?? []).some((j) => j.id === id)) return;
    setSelectedId(id);
    props.onJumped?.();
  });
  reportCount(props, "Jobs", () => jobs.data()?.length, () => runningCount(jobs.data()));
  const dag = sparkQuery<DagResult>(props.conn, "spark.dag.job", () => ({
    ...appParams(props.app),
    jobId: String(selected()?.id ?? -1),
  }), () => appDetailStaleMs(props.app), () => selected() != null && rightTab() === "DAG");
  const jobStages = createMemo(() => {
    const job = selected();
    if (!job) return null;
    const ids = new Set(job.stageIds);
    return (stages.data() ?? []).filter((s) => ids.has(s.id));
  });
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`jobs:${props.conn().id}`}
      open={!!selected()}
      onClose={() => setSelectedId(null)}
      defaultRatio={0.6}
      minPx={280}
      first={
        <div class="pane">
          <PaneHeader
            right={<ColumnsChooser tableKey={`spark-jobs:${props.conn().id}`} />}
          >
            <span class="pane-title">{jobs.data() ? counted(jobs.data()!.length, "job") : "Jobs"}</span>
            <FilterInput class="pane-filter" placeholder="Filter" value={jobFilter()} onChange={setJobFilter} />
          </PaneHeader>
          <DataTable
            tableKey={`spark-jobs:${props.conn().id}`}
            data={jobs.data() ?? []}
            columns={JOB_COLUMNS}
            rowKey={(j) => String(j.id)}
            loading={jobs.loading()}
            error={jobs.error()}
            onRetry={jobs.reload}
            emptyText="No jobs"
            selectedKey={selected() ? String(selected()!.id) : null}
            onSelect={(j) => setSelectedId(j.id)}
            filter={jobFilter()}
            hideChooser
          />
        </div>
      }
      second={
        <Show when={selected()}>
          <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
            <PaneHeader
              closable
              right={(
                <Show when={rightTab() === "Stages"}>
                  <ColumnsChooser tableKey={`spark-job-stages:${props.conn().id}`} />
                </Show>
              )}
            >
              <Tabs tabs={["Stages", "DAG"]} active={rightTab()} onSelect={setRightTab} />
            </PaneHeader>
            <For each={jobStages()?.filter((stage) => stage.failureReason)}>
              {(stage) => <FailureReason title={`Stage ${stage.id}`} text={stage.failureReason!} />}
            </For>
            <Show when={rightTab() === "Stages"}>
              <Show when={jobStages()}>
                {(list) => (
                  <DataTable
                    tableKey={`spark-job-stages:${props.conn().id}`}
                    data={list()}
                    columns={STAGE_COLUMNS}
                    rowKey={stageKey}
                    loading={stages.loading()}
                    error={stages.error()}
                    onRetry={stages.reload}
                    emptyText="No stages"
                    onOpen={(s) => props.onStageClick?.(s.id, s.attemptId)}
                    rowMenu={(s) => [{ label: "Open Stage", onClick: () => props.onStageClick?.(s.id, s.attemptId) }]}
                    hideChooser
                  />
                )}
              </Show>
            </Show>
            <Show when={rightTab() === "DAG"}>
              <DagView
                dag={dag.data()}
                loading={dag.loading()}
                error={dag.error()}
                onRetry={dag.reload}
                onStageClick={props.onStageClick}
              />
            </Show>
          </div>
        </Show>
      }
    />
  );
}
