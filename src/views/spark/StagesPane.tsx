import { createEffect, createMemo, createSignal, Show } from "solid-js";
import FilterInput from "../../components/FilterInput";
import DataTable from "../../components/DataTable";
import SplitPane from "../../components/SplitPane";
import PaneHeader from "../../components/PaneHeader";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import { counted } from "../../format";
import type { StageData } from "../../spark/types";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import { type PaneProps, reportCount, runningCount } from "./common";
import { forgetMissingRow } from "../missingRow";
import StageDetail from "./StageDetail";
import { STAGE_COLUMNS, stageKey } from "./stageColumns";

export default function StagesPane(props: PaneProps) {
  const stages = sparkQuery<StageData[]>(props.conn, "spark.stages", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const selected = createMemo(() => (stages.data() ?? []).find((s) => stageKey(s) === selectedKey()) ?? null);
  forgetMissingRow({ list: stages.data, selectedId: selectedKey, row: selected, clear: () => setSelectedKey(null) });
  const [stageFilter, setStageFilter] = createSignal("");
  reportCount(props, "Stages", () => stages.data()?.length, () => runningCount(stages.data()));
  createEffect(() => {
    const id = props.jumpTo?.();
    if (id == null) return;
    const attempt = props.jumpAttempt?.();
    const stage = (stages.data() ?? []).find((s) => s.id === id && (attempt === undefined || s.attemptId === attempt));
    if (stage) { setSelectedKey(stageKey(stage)); props.onJumped?.(); }
  });
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`stages:${props.conn().id}`}
      open={!!selected()}
      onClose={() => setSelectedKey(null)}
      defaultRatio={0.6}
      minPx={280}
      first={
        <div class="pane">
          <PaneHeader
            right={<ColumnsChooser tableKey={`spark-stages:${props.conn().id}`} />}
          >
            <span class="pane-title">{stages.data() ? counted(stages.data()!.length, "stage") : "Stages"}</span>
            <FilterInput class="pane-filter" placeholder="Filter" value={stageFilter()} onChange={setStageFilter} />
          </PaneHeader>
          <DataTable
            tableKey={`spark-stages:${props.conn().id}`}
            data={stages.data() ?? []}
            columns={STAGE_COLUMNS}
            rowKey={stageKey}
            loading={stages.loading()}
            error={stages.error()}
            onRetry={stages.reload}
            emptyText="No stages"
            selectedKey={selectedKey()}
            onSelect={(s) => setSelectedKey(stageKey(s))}
            filter={stageFilter()}
            hideChooser
          />
        </div>
      }
      second={
        <Show when={selected()}>
          {(s) => <StageDetail conn={props.conn} app={props.app} stage={s()} onStageClick={props.onStageClick} onLogOpen={props.onLogOpen} />}
        </Show>
      }
    />
  );
}
