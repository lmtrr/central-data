import { createEffect, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { PRESET_LABELS, presetRange, rangeLabel, type DatePreset, type DateRange } from "../daterange";
import { parseDateTimeInput, showsUtc, toDateTimeInput } from "../format";
import { setSetting, setting } from "../store";
import { createAnchoredStyle } from "./anchor";
import { closeOnEscape } from "./escape";

const PRESETS: DatePreset[] = ["any", "hour", "day", "week", "month"];

interface Props {
  label: "Started" | "Finished";
  settingKey: string;
  onChange: (range: DateRange) => void;
}

function FilterPopup(props: { anchor: HTMLElement; onEscape: () => void; children: JSX.Element }) {
  let el!: HTMLDivElement;
  const style = createAnchoredStyle({ anchor: () => props.anchor, popup: () => el, edge: "left" });
  closeOnEscape(() => el, () => props.onEscape());
  return <div ref={el} class="popup" style={style()}>{props.children}</div>;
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

  function closeAndFocus() {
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
    if (preset !== "custom") closeAndFocus();
  }

  return (
    <span class="date-filter" ref={root}>
      <button ref={toggle} aria-expanded={open()} onClick={() => setOpen(!open())}>
        {props.label}: {rangeLabel(current())} <ChevronDown size={12} />
      </button>
      <Show when={open()}>
        <FilterPopup anchor={toggle} onEscape={closeAndFocus}>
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
                value={toDateTimeInput(customFrom())}
                onInput={(e) => { setCustomFrom(parseDateTimeInput(e.currentTarget.value)); apply("custom"); }}
              />
              <input
                type="datetime-local"
                aria-label="To"
                aria-invalid={customReversed()}
                value={toDateTimeInput(customTo())}
                onInput={(e) => { setCustomTo(parseDateTimeInput(e.currentTarget.value)); apply("custom"); }}
              />
              <Show when={showsUtc()}><span class="cf-hint">UTC</span></Show>
              <Show when={customReversed()}>
                <span class="error" role="alert">The start is after the end.</span>
              </Show>
            </div>
          </Show>
        </FilterPopup>
      </Show>
    </span>
  );
}
