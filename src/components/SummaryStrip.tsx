import { Index, Show } from "solid-js";
import type { StatusTone } from "../format";
import StatusIcon from "./StatusIcon";

const WARNING_SHARE = 0.8;
const ERROR_SHARE = 0.95;
const ICON_SIZE = 16;

export interface Metric {
  label: string;
  value: string;
  /** With a total above zero, a meter shows the used part. */
  used?: number | null;
  total?: number | null;
  /** Shows the icon of this status before the value. */
  tone?: StatusTone;
}

function meterLevel(share: number): string {
  if (share >= ERROR_SHARE) return "error";
  return share >= WARNING_SHARE ? "warning" : "";
}

function Meter(props: { label: string; text: string; used: number; total: number }) {
  const used = () => Math.min(Math.max(props.used, 0), props.total);
  const share = () => used() / props.total;
  return (
    <div class="meter" role="meter" aria-label={props.label} aria-valuetext={props.text}
      aria-valuenow={used()} aria-valuemin={0} aria-valuemax={props.total}>
      <div class={`fill ${meterLevel(share())}`} style={{ width: `${share() * 100}%` }} />
    </div>
  );
}

// Each refresh makes new metrics. Index keeps the nodes, so the transition of the meter runs.
export default function SummaryStrip(props: { metrics: Metric[] }) {
  return (
    <div class="summary-strip">
      <Index each={props.metrics}>
        {(metric) => (
          <div class="metric">
            <div class="value">
              <Show when={metric().tone}>{(tone) => <StatusIcon status={null} tone={tone()} size={ICON_SIZE} />}</Show>
              {metric().value}
            </div>
            <div class="label">{metric().label}</div>
            <Show when={metric().used != null && (metric().total ?? 0) > 0}>
              <Meter label={metric().label} text={metric().value} used={metric().used!} total={metric().total!} />
            </Show>
          </div>
        )}
      </Index>
    </div>
  );
}
