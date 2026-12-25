import { createMemo, For, Show } from "solid-js";
import CircleX from "lucide-solid/icons/circle-x";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { findInsights, type Insight } from "../../spark/insights";
import type { ExecutorSummary, StageData } from "../../spark/types";
import { hasLog, type PaneProps } from "./common";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";

const ICON_SIZE = 14;

export default function InsightsPane(props: PaneProps) {
  const read = <T,>(method: string) =>
    sparkQuery<T>(props.conn, method, () => appParams(props.app), () => appDetailStaleMs(props.app));
  const stages = read<StageData[]>("spark.stages");
  const executors = read<ExecutorSummary[]>("spark.executors");
  const error = () => stages.error() ?? executors.error();
  const insights = createMemo(() => findInsights(stages.data() ?? [], executors.data() ?? []));

  const hasAttempts = (stageId?: number) => (stages.data() ?? []).filter((s) => s.id === stageId).length > 1;
  const stageLabel = ({ stageId, attemptId }: Insight) =>
    `Stage ${stageId}${hasAttempts(stageId) ? `, attempt ${attemptId}` : ""}`;

  const executorHasLog = (id: string | undefined) => (executors.data() ?? []).some((e) => e.id === id && hasLog(e));

  return (
    <div class="insights">
      <Show when={error()}>
        <div class="error-banner">
          <span class="msg">{error()}</span>
          <button onClick={() => { stages.reload(); executors.reload(); }}>Retry</button>
        </div>
      </Show>
      <Show when={!stages.loading() && !executors.loading()} fallback={<div class="nothing">Loading…</div>}>
        <For each={insights()} fallback={<Show when={!error()}><div class="nothing">The app found no common problem in the stages and executors.</div></Show>}>
          {(insight) => (
            <div class={`insight ${insight.level}`}>
              <Show when={insight.level === "error"} fallback={<TriangleAlert size={ICON_SIZE} />}><CircleX size={ICON_SIZE} /></Show>
              <div class="insight-text">
                <strong>{insight.title}</strong>
                <span>{insight.advice}</span>
              </div>
              <Show when={executorHasLog(insight.executorId)}>
                <button class="link-button" onClick={() => props.onLogOpen?.(insight.executorId!)}>Open log</button>
              </Show>
              <Show when={insight.stageId !== undefined}>
                <button class="link-button" onClick={() => props.onStageClick?.(insight.stageId!, insight.attemptId)}>{stageLabel(insight)}</button>
              </Show>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
