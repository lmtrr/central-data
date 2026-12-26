import { createMemo, createSignal } from "solid-js";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { liveBounds, presetRange, type DatePreset, type DateRange } from "../../daterange";
import { filterApps, sortApps, type SparkApplication } from "../../format";
import { callSidecar } from "../../sidecar";
import { setSetting, setting } from "../../store";
import { APPS_STALE_MS, CACHE_MS, cacheMs, queryFrom } from "./query";

const APPS_METHOD = "spark.applications";
const DEFAULT_LIMIT = 100;

export const APP_STATES = ["RUNNING", "COMPLETED"] as const;
export type AppState = (typeof APP_STATES)[number];

function savedRange(key: string): DateRange {
  const saved = setting<{ preset: DatePreset; from: number | null; to: number | null }>(
    key, { preset: "any", from: null, to: null });
  return presetRange(saved.preset, Date.now(), saved.from, saved.to);
}

// The cache key holds the preset name, not its timestamps. The timestamps change at each request.
const rangeKey = (range: DateRange) =>
  (range.preset === "custom" ? { from: range.from, to: range.to } : range.preset);

/** The applications of a Spark History Server, with the filters that the user sets. */
export function createAppList(conn: () => Connection) {
  const [filter, setFilter] = createSignal("");
  const [states, setStates] = createSignal<Set<AppState>>(new Set(setting(`states:${conn().id}`, [...APP_STATES])));
  const [limit, setLimit] = createSignal<number | null>(setting(`limit:${conn().id}`, DEFAULT_LIMIT));
  const [started, setStarted] = createSignal(savedRange(`started:${conn().id}`));
  const [finished, setFinished] = createSignal(savedRange(`finished:${conn().id}`));

  function requestParams(): Record<string, unknown> {
    const now = Date.now();
    const start = liveBounds(started(), now);
    const end = liveBounds(finished(), now);
    return {
      ...(start.from != null && { minDate: start.from }),
      ...(start.to != null && { maxDate: start.to }),
      ...(end.from != null && { minEndDate: end.from }),
      ...(end.to != null && { maxEndDate: end.to }),
      ...(states().size === 1 && { status: [...states()][0].toLowerCase() }),
      ...(limit() != null && { limit: limit() }),
    };
  }

  const requestKey = () => ({
    started: rangeKey(started()), finished: rangeKey(finished()), states: [...states()].sort(), limit: limit(),
  });

  const hasCustomRange = () => [started(), finished()].some((range) => range.preset === "custom");

  const apps = queryFrom<SparkApplication[]>(() => ({
    queryKey: [conn().id, APPS_METHOD, requestKey()],
    queryFn: () => callSidecar<SparkApplication[]>(
      APPS_METHOD, { baseUrl: conn().url, ...connExtras(conn()), ...requestParams() }, conn().id),
    staleTime: APPS_STALE_MS,
    // Each edit of a custom range makes a new key, so these lists must not stay in the cache.
    gcTime: hasCustomRange() ? CACHE_MS : cacheMs(APPS_METHOD),
  }));

  const filtered = createMemo(() =>
    sortApps(filterApps(apps.data() ?? [], {
      text: filter(),
      states: states(),
      limit: limit(),
      started: liveBounds(started(), Date.now()),
      finished: liveBounds(finished(), Date.now()),
    })),
  );

  function emptyText(): string {
    const loaded = apps.data()?.length ?? 0;
    if (!loaded || !filter().trim()) return "No applications";
    const noMatch = "No application matches the filter";
    const maximum = limit();
    if (maximum === null || loaded < maximum) return noMatch;
    return `${noMatch}. The list has only ${maximum} applications, so a higher limit can show more.`;
  }

  function toggleState(state: AppState) {
    const next = new Set(states());
    if (next.has(state) && next.size === 1) return;
    if (next.has(state)) next.delete(state); else next.add(state);
    setStates(next);
    setSetting(`states:${conn().id}`, [...next]);
  }

  function saveLimit(value: number | null) {
    setLimit(value);
    setSetting(`limit:${conn().id}`, value);
  }

  return {
    apps, filtered, emptyText, filter, setFilter, states, toggleState, limit, setLimit: saveLimit, setStarted, setFinished,
  };
}

export type AppList = ReturnType<typeof createAppList>;
