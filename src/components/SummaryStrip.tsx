import { Index, Show } from "solid-js";
import type { StatusTone } from "../format";
import Meter from "./Meter";
import StatusIcon from "./StatusIcon";

export interface Metric {
  label: string;
  value: string;
  /** With a total above zero, a meter shows the used part. */
  used?: number | null;
  total?: number | null;
  /** A full meter is normal, so it has no warning color. */
  neutral?: boolean;
  /** Shows the icon of this status before the value. */
  tone?: StatusTone;
}

// Each refresh makes new metrics. Index keeps the nodes, so the transition of the meter runs.
export default function SummaryStrip(props: { metrics: Metric[] }) {
  return (
    <div class="summary-strip">
      <Index each={props.metrics}>
        {(metric) => (
          <div class="metric">
            <div class="label">{metric().label}</div>
            <div class="value">
              <Show when={metric().tone}>{(tone) => <StatusIcon status={null} tone={tone()} />}</Show>
              {metric().value}
            </div>
            <Show when={metric().used != null && (metric().total ?? 0) > 0}>
              <Meter label={metric().label} text={metric().value} used={metric().used!} total={metric().total!} neutral={metric().neutral} />
            </Show>
          </div>
        )}
      </Index>
    </div>
  );
}
