import { errorText } from "../../errorText";
import { createEffect, onCleanup } from "solid-js";
import { createQuery, QueryClient, type UndefinedInitialDataOptions } from "@tanstack/solid-query";
import { connExtras } from "../../connections/params";
import { callSidecar } from "../../sidecar";
import { appStatus, latestAttempt } from "../../format";
import type { SparkApplication } from "../../format";
import type { Connection } from "../../connections/types";
import { setSetting, setting } from "../../store";

export const CACHE_MS = 10 * 60_000;

// The command palette reads these lists from the cache, also when no view uses them for a long time.
const PALETTE_LISTS: ReadonlySet<unknown> = new Set([
  "spark.applications", "yarn.applications", "sparkMaster.state", "emr.clusters", "kafka.topics",
  "hive.tables", "glue.tables", "flink.jobs",
]);

export const cacheMs = (method: unknown): number => (PALETTE_LISTS.has(method) ? Infinity : CACHE_MS);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      gcTime: CACHE_MS,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

export const APPS_STALE_MS = 5_000;
export const RUNNING_STALE_MS = 10_000;
export const NOTES_STALE_MS = 30_000;

export function appDetailStaleMs(app: SparkApplication): number {
  return appStatus(app) === "COMPLETED" ? Infinity : RUNNING_STALE_MS;
}

export interface Query<T> {
  data: () => T | null;
  loading: () => boolean;
  error: () => string | null;
  reload: () => void;
  poll: () => void;
}

export function cachedQuery<T>(
  key: () => unknown[],
  fetch: () => Promise<T>,
  staleTime: number | (() => number) = 10_000,
  enabled: () => boolean = () => true,
): Query<T> {
  return queryFrom(() => {
    const queryKey = key();
    return {
      queryKey,
      queryFn: fetch,
      staleTime: typeof staleTime === "function" ? staleTime() : staleTime,
      gcTime: cacheMs(queryKey[1]),
      enabled: enabled(),
    };
  });
}

export function queryFrom<T>(options: UndefinedInitialDataOptions<T>): Query<T> {
  const q = createQuery(options, () => queryClient);
  return {
    data: () => (q.data ?? null),
    loading: () => q.isLoading,
    error: () => (q.error ? errorText(q.error) : null),
    reload: () => void q.refetch(),
    poll: () => void q.refetch({ cancelRefetch: false }),
  };
}

export function sparkQuery<T>(
  conn: () => Connection,
  method: string,
  params: () => Record<string, unknown>,
  staleTime: number | (() => number) = 10_000,
  enabled: () => boolean = () => true,
): Query<T> {
  return cachedQuery(
    () => [conn().id, method, params()],
    () =>
      callSidecar<T>(
        method,
        { baseUrl: conn().url, ...connExtras(conn()), ...params() },
        conn().id,
      ),
    staleTime,
    enabled,
  );
}

export function invalidateConnection(connId: string): void {
  void queryClient.invalidateQueries({ queryKey: [connId] });
}

/** Lets a running request finish. A server that is slower than the interval must also get to answer. */
export function autoRefreshConnection(connId: string): void {
  void queryClient.invalidateQueries({ queryKey: [connId] }, { cancelRefetch: false });
}

export function appParams(app: SparkApplication): Record<string, unknown> {
  const attemptId = latestAttempt(app)?.attemptId;
  return { appId: app.id, ...(attemptId ? { attemptId } : {}) };
}

export function sparkUiUrl(conn: Connection, app: SparkApplication): string {
  const attemptId = latestAttempt(app)?.attemptId;
  const base = (conn.url ?? "").replace(/\/+$/, "");
  return `${base}/history/${app.id}/${attemptId ? `${attemptId}/` : ""}`;
}

export const DETAIL_PREFETCH_METHODS = [
  "spark.jobs",
  "spark.stages",
  "spark.executors",
  "spark.environment",
  "spark.storage",
  "spark.sql",
] as const;

/**
 * The neighbors of the selected application, so that the arrow keys show their details at once.
 * A Spark History Server reads the full event log of each application, so more of them would slow it down for all users.
 */
export function prefetchPlan(apps: SparkApplication[], selectedId: string, cachedIds: ReadonlySet<string>): SparkApplication[] {
  const index = apps.findIndex((a) => a.id === selectedId);
  if (index < 0) return [];
  return [apps[index + 1], apps[index - 1]]
    .filter((a) => a && appStatus(a) === "COMPLETED" && !cachedIds.has(a.id));
}

export function prefetchAppDetail(conn: Connection, app: SparkApplication, method: string): Promise<unknown> {
  const params = appParams(app);
  return queryClient.prefetchQuery({
    queryKey: [conn.id, method, params],
    queryFn: () =>
      callSidecar(method, { baseUrl: conn.url, ...connExtras(conn), ...params }, conn.id),
    staleTime: appDetailStaleMs(app),
    retry: 1,
  });
}

export function appDetailCached(connId: string, app: SparkApplication): boolean {
  return queryClient.getQueryData([connId, "spark.jobs", appParams(app)]) !== undefined;
}

export const AUTO_REFRESH_CHOICES = [
  { label: "Off", seconds: 0 },
  { label: "5s", seconds: 5 },
  { label: "10s", seconds: 10 },
  { label: "30s", seconds: 30 },
  { label: "60s", seconds: 60 },
] as const;

export function autoRefreshSeconds(connId: string): number {
  return setting(`autorefresh:${connId}`, setting("defaultAutoRefresh", 0));
}

export function setAutoRefreshSeconds(connId: string, seconds: number): void {
  setSetting(`autorefresh:${connId}`, seconds);
}

export function startAutoRefresh(seconds: () => number, tick: () => void): void {
  createEffect(() => {
    const interval = seconds();
    if (interval <= 0) return;
    const timer = setInterval(tick, interval * 1000);
    onCleanup(() => clearInterval(timer));
  });
}
