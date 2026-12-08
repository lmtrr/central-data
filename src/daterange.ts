export type DatePreset = "any" | "hour" | "day" | "week" | "month" | "custom";

export interface DateRange {
  preset: DatePreset;
  from: number | null;
  to: number | null;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const PRESET_SPANS: Partial<Record<DatePreset, number>> = {
  hour: HOUR_MS,
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
};

export function presetRange(preset: DatePreset, now: number, customFrom?: number | null, customTo?: number | null): DateRange {
  const span = PRESET_SPANS[preset];
  if (span !== undefined) return { preset, from: now - span, to: now };
  if (preset === "custom") {
    const from = customFrom ?? null;
    const to = customTo ?? null;
    if (from != null && to != null && from > to) return { preset, from: to, to: from };
    return { preset, from, to };
  }
  return { preset: "any", from: null, to: null };
}

// A preset is relative to the current time. Its end stays open so that new items are not cut off.
export function liveBounds(range: DateRange, now: number): Pick<DateRange, "from" | "to"> {
  const span = PRESET_SPANS[range.preset];
  if (span !== undefined) return { from: now - span, to: null };
  if (range.preset === "custom") return { from: range.from, to: range.to };
  return { from: null, to: null };
}

export const PRESET_LABELS: Record<DatePreset, string> = {
  any: "Any time",
  hour: "Last hour",
  day: "Last 24 hours",
  week: "Last 7 days",
  month: "Last 30 days",
  custom: "Custom range",
};

export function rangeLabel(range: DateRange): string {
  if (range.preset !== "custom") return PRESET_LABELS[range.preset];
  const pad = (n: number) => String(n).padStart(2, "0");
  const fmt = (ms: number | null) => {
    if (ms == null) return "…";
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  return `${fmt(range.from)} – ${fmt(range.to)}`;
}
