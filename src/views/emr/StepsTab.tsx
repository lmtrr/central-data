import { createMemo, createSignal, Show } from "solid-js";
import FilterInput from "../../components/FilterInput";
import DetailGrid, { type Detail } from "../../components/DetailGrid";
import DataTable, { type Col } from "../../components/DataTable";
import OpenLocation from "../../components/OpenLocation";
import DetailHeader from "../../components/DetailHeader";
import SplitPane from "../../components/SplitPane";
import type { Connection } from "../../connections/types";
import { counted, formatTime } from "../../format";
import { forgetMissingRow } from "../missingRow";
import { emrPages, type Page, PartialNote } from "./pages";
import { elapsed, text, type Timed } from "./clusters";

interface EmrStep {
  id: string;
  name: string | null;
  state: string | null;
  actionOnFailure: string | null;
  jar: string | null;
  mainClass: string | null;
  args: string[];
  createdAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  failureReason: string | null;
  failureMessage: string | null;
  failureLogFile: string | null;
}
interface StepPage extends Page { steps: EmrStep[] }

const STEP_COLUMNS: Col<Timed<EmrStep>>[] = [
  { id: "name", header: "Name", accessor: (s) => s.name, width: 240, flexible: true },
  { id: "state", header: "State", kind: "status", accessor: (s) => s.state, width: 130 },
  { id: "started", header: "Start time", kind: "date", accessor: (s) => s.startedAt, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (s) => s.elapsed, width: 100 },
];

function stepDetails(step: EmrStep): Detail[] {
  const failure: [string, string | null][] = [
    ["Failure reason", step.failureReason],
    ["Failure message", step.failureMessage],
    ["Failure log file", step.failureLogFile],
  ];
  return [
    ...failure.flatMap(([label, value]): Detail[] => (value ? [[label, value, { wide: true }]] : [])),
    ["Step ID", step.id],
    ["Jar", text(step.jar), { wide: true }],
    ["Main class", text(step.mainClass)],
    ["Arguments", step.args.join("\n") || "—", { wide: true }],
    ["Action on failure", text(step.actionOnFailure)],
    ["Created", formatTime(step.createdAt)],
    ["Ended", formatTime(step.endedAt)],
  ];
}

export function StepsTab(props: { conn: () => Connection; clusterId: string; clusterLogs: string | null | undefined }) {
  const [filter, setFilter] = createSignal("");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const list = emrPages<StepPage>(props.conn, "emr.steps", () => ({ clusterId: props.clusterId }));
  const steps = createMemo(() => (list.pages() ?? []).flatMap((page) => page.steps)
    .map((s) => ({ ...s, elapsed: elapsed(s.startedAt, s.endedAt, list.loadedAt()) })));
  const selected = createMemo(() => steps().find((s) => s.id === selectedId()) ?? null);
  forgetMissingRow({ list: list.pages, selectedId, row: selected, clear: () => setSelectedId(null) });
  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter" label="Filter steps" value={filter()} onChange={setFilter} />
      </div>
      <PartialNote list={list} loaded={counted(steps().length, "step")} />
      <SplitPane
        direction="horizontal"
        persistKey={`emr-steps:${props.conn().id}`}
        defaultRatio={0.5}
        open={!!selected()}
        onClose={() => setSelectedId(null)}
        first={
          <DataTable
            tableKey={`emr-steps:${props.conn().id}`}
            data={steps()}
            columns={STEP_COLUMNS}
            rowKey={(s) => s.id}
            loading={list.loading()}
            error={list.error()}
            onRetry={list.retry}
            emptyText={list.hasMore() ? "No steps in the loaded pages" : "No steps"}
            noMatchText={list.hasMore() ? "No loaded steps match the filter" : undefined}
            filter={filter()}
            selectedKey={selectedId()}
            onSelect={(s) => setSelectedId(s.id)}
          />
        }
        second={
          <Show when={selected()}>
            {(step) => (
              <div class="pane">
                <DetailHeader name={text(step().name)}>
                  <OpenLocation
                    location={props.clusterLogs ? `${props.clusterLogs}steps/${step().id}/` : null}
                    label="Open step logs"
                  />
                </DetailHeader>
                <DetailGrid rows={stepDetails(step())} />
              </div>
            )}
          </Show>
        }
      />
    </>
  );
}
