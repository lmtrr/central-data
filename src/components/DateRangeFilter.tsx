import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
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

  let root!: HTMLSpanElement;
  let toggle!: HTMLButtonElement;
  const customReversed = () => {
    const from = customFrom();
    const to = customTo();
    return from != null && to != null && from > to;
  };

  function closeOutside(e: MouseEvent) {
    if (!root.contains(e.target as Node)) setOpen(false);
  }
  createEffect(() => {
    if (!open()) return;
    window.addEventListener("mousedown", closeOutside);
    onCleanup(() => window.removeEventListener("mousedown", closeOutside));
  });

  function closeOnEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || !open()) return;
    e.stopPropagation();
    setOpen(false);
    toggle.focus();
  }

  function apply(preset: DatePreset) {
    if (preset === "custom") {
      if (customReversed()) return;
      setSetting(props.settingKey, { preset, from: customFrom(), to: customTo() });
    } else {
      setSetting(props.settingKey, { preset, from: null, to: null });
    }
    props.onChange(current());
    if (preset === "custom") return;
    setOpen(false);
    toggle.focus();
  }

  return (
    <span class="date-filter" ref={root} onKeyDown={closeOnEscape}>
      <button ref={toggle} aria-expanded={open()} onClick={() => setOpen(!open())}>
        {props.label}: {rangeLabel(current())} <ChevronDown size={12} />
      </button>
      <Show when={open()}>
        <div class="popup" style={{ position: "absolute", top: "100%", left: 0 }}>
          <For each={PRESETS}>
            {(p) => (
              <button class="item" aria-pressed={saved().preset === p} onClick={() => apply(p)}>
                <input type="radio" checked={saved().preset === p} tabIndex={-1} aria-hidden="true" readOnly />
                {PRESET_LABELS[p]}
              </button>
            )}
          </For>
          <button class="item" aria-pressed={saved().preset === "custom"} onClick={() => apply("custom")}>
            <input type="radio" checked={saved().preset === "custom"} tabIndex={-1} aria-hidden="true" readOnly />
            Custom range
          </button>
          <Show when={saved().preset === "custom"}>
            <div class="custom-range">
              <input
                type="datetime-local"
                aria-label="From"
                aria-invalid={customReversed()}
                value={toInputValue(customFrom())}
                onInput={(e) => { setCustomFrom(e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : null); apply("custom"); }}
              />
              <input
                type="datetime-local"
                aria-label="To"
                aria-invalid={customReversed()}
                value={toInputValue(customTo())}
                onInput={(e) => { setCustomTo(e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : null); apply("custom"); }}
              />
              <Show when={customReversed()}>
                <span class="error" role="alert">The start is after the end.</span>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </span>
  );
}
