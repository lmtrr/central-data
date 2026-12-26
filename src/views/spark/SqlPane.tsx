import { createMemo, createSignal, For, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import { copyOrReport } from "../../clipboard";
import FilterInput from "../../components/FilterInput";
import DataTable, { type Col } from "../../components/DataTable";
import SplitPane from "../../components/SplitPane";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import PaneHeader from "../../components/PaneHeader";
import Tabs from "../../components/Tabs";
import { counted } from "../../format";
import { LABELS } from "../../spark/labels";
import type { SqlExecutionDetail, SqlExecutionInfo, SqlMetric } from "../../spark/types";
import { reportCount, runningCount, type PaneProps } from "./common";
import { forgetMissingRow } from "../missingRow";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import FailureReason from "./FailureReason";

const inOrder = (jobIds: number[]) => [...jobIds].sort((a, b) => a - b);
const jobList = (jobIds: number[]) => inOrder(jobIds).join(", ");

const SQL_COLUMNS: Col<SqlExecutionInfo>[] = [
  { id: "id", header: LABELS.sql.id, kind: "number", accessor: (s) => s.id, width: 60 },
  { id: "status", header: LABELS.sql.status, kind: "status", accessor: (s) => s.status, width: 110 },
  { id: "description", header: LABELS.sql.description, accessor: (s) => s.description, width: 300 },
  { id: "submitted", header: LABELS.sql.submitted, kind: "date", accessor: (s) => s.submissionTime, width: 170 },
  { id: "duration", header: LABELS.sql.duration, kind: "duration", accessor: (s) => s.duration, width: 100 },
  { id: "running", header: LABELS.sql.runningJobs, accessor: (s) => jobList(s.runningJobIds), width: 110 },
  { id: "succeeded", header: LABELS.sql.succeededJobs, accessor: (s) => jobList(s.successJobIds), width: 120 },
  { id: "failed", header: LABELS.sql.failedJobs, accessor: (s) => jobList(s.failedJobIds), width: 100 },
];

export default function SqlPane(props: PaneProps) {
  const sql = sparkQuery<SqlExecutionInfo[]>(props.conn, "spark.sql", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const selected = createMemo(() => sql.data()?.find((s) => s.id === selectedId()));
  forgetMissingRow({ list: sql.data, selectedId, row: selected, clear: () => setSelectedId(null) });
  const [filter, setFilter] = createSignal("");
  reportCount(props, "SQL", () => sql.data()?.length, () => runningCount(sql.data()));
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`sql:${props.conn().id}`}
      open={!!selected()}
      onClose={() => setSelectedId(null)}
      defaultRatio={0.5}
      minPx={280}
      first={
        <div class="pane">
          <PaneHeader right={<ColumnsChooser tableKey={`spark-sql:${props.conn().id}`} />}>
            <span class="pane-title">{sql.data() ? counted(sql.data()!.length, "query", "queries") : "Queries"}</span>
            <FilterInput class="pane-filter" placeholder="Filter" value={filter()} onChange={setFilter} />
          </PaneHeader>
          <DataTable
            tableKey={`spark-sql:${props.conn().id}`}
            data={sql.data() ?? []}
            columns={SQL_COLUMNS}
            rowKey={(s) => String(s.id)}
            loading={sql.loading()}
            error={sql.error()}
            onRetry={sql.reload}
            emptyText="No SQL executions"
            selectedKey={selected() ? String(selected()!.id) : null}
            onSelect={(s) => setSelectedId(s.id)}
            filter={filter()}
            hideChooser
          />
        </div>
      }
      second={
        <Show when={selected()}>
          {(execution) => <SqlDetail {...props} execution={execution()} />}
        </Show>
      }
    />
  );
}

/**
 * Spark gives "total (min, med, max (stageId: taskId))\n62 ms (14 ms, 16 ms, 16 ms (stage 0.0: task 3))".
 * An average has no total: "(min, med, max (stageId: taskId)):\n(1, 1.5, 2 (stage 3.0: task 4))".
 */
export function metricParts({ value }: SqlMetric): { total: string; spread?: string } {
  const text = value.slice(value.indexOf("\n") + 1);
  const [, average, values] = /^\((([^()]*).*)\)$/.exec(text) ?? [];
  if (average !== undefined) return { total: values.trim(), spread: `min, median, max: ${average}` };
  const [, total, spread] = /^(.*?) \((.*)\)$/.exec(text) ?? [];
  return total === undefined ? { total: text } : { total, spread: `min, median, max: ${spread}` };
}

function SqlDetail(props: PaneProps & { execution: SqlExecutionInfo }) {
  const [tab, setTab] = createSignal("Operators");
  const detail = sparkQuery<SqlExecutionDetail>(props.conn, "spark.sql.execution",
    () => ({ ...appParams(props.app), executionId: String(props.execution.id) }), () => appDetailStaleMs(props.app));
  const operators = createMemo(() => (detail.data()?.nodes ?? []).filter((node) => node.metrics.length > 0)
    .sort((a, b) => a.nodeId - b.nodeId));
  const jobIds = () => inOrder([...props.execution.runningJobIds, ...props.execution.failedJobIds, ...props.execution.successJobIds]);
  return (
    <div class="pane">
      <PaneHeader closable right={(
        <span class="job-links">
          <For each={jobIds()}>
            {(id) => <button class="link-button" onClick={() => props.onJobClick?.(id)}>Job {id}</button>}
          </For>
        </span>
      )}>
        <Tabs tabs={["Operators", "Plan"]} active={tab()} onSelect={setTab} />
      </PaneHeader>
      <Show when={detail.error()}>
        <div class="error-banner"><span class="msg">{detail.error()}</span><button onClick={detail.reload}>Retry</button></div>
      </Show>
      <Show when={detail.data()?.errorMessage}>
        {(message) => <FailureReason title="Failure" text={message()} />}
      </Show>
      <Show when={detail.data()} fallback={<Show when={detail.loading()}><div class="nothing">Loading…</div></Show>}>
        <Show when={tab() === "Plan"}>
          <Show when={detail.data()!.planDescription} fallback={<div class="nothing">The server gives no plan for this query.</div>}>
            {(plan) => (
              <>
                <div class="toolbar"><button onClick={() => copyOrReport(plan())}><Copy size={13} /> Copy plan</button></div>
                <pre class="sql-plan">{plan()}</pre>
              </>
            )}
          </Show>
        </Show>
        <Show when={tab() === "Operators"}>
          <div class="sql-operators">
            <For each={operators()} fallback={<div class="nothing">No operator metrics</div>}>
              {(node) => (
                <div class="kv-section kv-grid">
                  <div class="head">{node.nodeName}</div>
                  <table>
                    <For each={node.metrics}>
                      {(metric) => (
                        <tr title={metricParts(metric).spread}>
                          <td class="k">{metric.name}</td><td>{metricParts(metric).total}</td>
                        </tr>
                      )}
                    </For>
                  </table>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
