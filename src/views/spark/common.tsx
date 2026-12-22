import { createEffect, For } from "solid-js";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";

export interface PaneProps {
  conn: () => Connection;
  app: SparkApplication;
  onCounts?: (update: Record<string, TabCount | undefined>) => void;
  onStageClick?: (stageId: number) => void;
  onJobClick?: (jobId: number) => void;
  jumpTo?: () => number | null;
  onJumped?: () => void;
}

export interface TabCount {
  total: number;
  running: number;
}

export function reportCount(props: PaneProps, name: string, n: () => number | undefined, running: () => number = () => 0): void {
  createEffect(() => {
    const total = n();
    props.onCounts?.({ [name]: total === undefined ? undefined : { total, running: running() } });
  });
}

export function SubTabs(props: { tabs: string[]; active: () => string; onPick: (t: string) => void }) {
  return (
    <div class="subtabs">
      <For each={props.tabs}>
        {(t) => (
          <div class={`subtab ${props.active() === t ? "active" : ""}`} onClick={() => props.onPick(t)}>{t}</div>
        )}
      </For>
    </div>
  );
}
