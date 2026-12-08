import { createSignal, For, Show } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { PRESET_LABELS, presetRange, rangeLabel, type DatePreset, type DateRange } from "../daterange";
import { setSetting, setting } from "../store";

const PRESETS: DatePreset[] = ["any", "hour", "day", "week", "month"];

interface Props {
  label: "Started" | "Finished";
  settingKey: string;
  onChange: (range: DateRange) => void;
}

function toInputValue(ms: number | null): string {
  if (ms == null) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function DateRangeFilter(props: Props) {
  const saved = () => setting<{ preset: DatePreset; from: number | null; to: number | null }>(
    props.settingKey, { preset: "any", from: null, to: null });
  const [open, setOpen] = createSignal(false);
  const [customFrom, setCustomFrom] = createSignal(saved().from);
  const [customTo, setCustomTo] = createSignal(saved().to);
  const current = () => presetRange(saved().preset, Date.now(), saved().from, saved().to);

  function apply(preset: DatePreset) {
    if (preset === "custom") {
      const from = customFrom();
      const to = customTo();
      if (from != null && to != null && from > to) return;
      setSetting(props.settingKey, { preset, from, to });
    } else {
      setSetting(props.settingKey, { preset, from: null, to: null });
    }
    props.onChange(current());
    if (preset !== "custom") setOpen(false);
  }

  return (
    <span class="date-filter">
      <button onClick={() => setOpen(!open())}>
        {props.label}: {rangeLabel(current())} <ChevronDown size={12} />
      </button>
      <Show when={open()}>
        <div class="popup" style={{ position: "absolute", top: "100%", left: 0 }}>
          <For each={PRESETS}>
            {(p) => (
              <div class="item" onClick={() => apply(p)}>
                <input type="radio" checked={saved().preset === p} readOnly />
                {PRESET_LABELS[p]}
              </div>
            )}
          </For>
          <div class="item" onClick={() => apply("custom")}>
            <input type="radio" checked={saved().preset === "custom"} readOnly />
            Custom range
          </div>
          <Show when={saved().preset === "custom"}>
            <div class="custom-range">
              <input
                type="datetime-local"
                value={toInputValue(customFrom())}
                onInput={(e) => { setCustomFrom(e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : null); apply("custom"); }}
              />
              <input
                type="datetime-local"
                value={toInputValue(customTo())}
                onInput={(e) => { setCustomTo(e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : null); apply("custom"); }}
              />
            </div>
          </Show>
        </div>
      </Show>
    </span>
  );
}
