import { errorText } from "../../errorText";
import { createEffect, onCleanup } from "solid-js";
import { unwrap } from "solid-js/store";
import { createQuery, type UndefinedInitialDataOptions } from "@tanstack/solid-query";
import { connExtras } from "../../connections/params";
import { callSidecar } from "../../sidecar";
import { appStatus, latestAttempt } from "../../format";
import type { SparkApplication } from "../../format";
import type { Connection, FileSystemType, ObjectStoreType } from "../../connections/types";
import { CACHE_MS, queryClient } from "../../queryClient";
import { setSetting, setting } from "../../store";

export { CACHE_MS, queryClient };

// The command palette reads these lists from the cache, also when no view uses them for a long time.
const PALETTE_LISTS: ReadonlySet<unknown> = new Set([
  "spark.applications", "yarn.applications", "sparkMaster.state", "emr.clusters", "kafka.topics",
  "hive.tables", "glue.tables", "flink.jobs",
]);

export const cacheMs = (method: unknown): number => (PALETTE_LISTS.has(method) ? Infinity : CACHE_MS);

export const APPS_STALE_MS = 5_000;
export const RUNNING_STALE_MS = 10_000;
export const NOTES_STALE_MS = 30_000;

/** The time for which an answer stays fresh. It can depend on the time of the answer. */
type StaleTime = number | ((query: { state: { dataUpdatedAt: number } }) => number);

const completeSince = new Map<string, number>();

/** The details of a complete application do not change. An answer from before its end can miss the last jobs. */
function appDetailStaleMs(app: SparkApplication): StaleTime {
  if (appStatus(app) !== "COMPLETED") return RUNNING_STALE_MS;
  const attempt = JSON.stringify(appParams(app));
  const seenAt = completeSince.get(attempt) ?? Date.now();
  completeSince.set(attempt, seenAt);
  return ({ state }) => (state.dataUpdatedAt >= seenAt ? Infinity : 0);
}

export interface Query<T> {
  data: () => T | null;
  /** The time of the last answer. It changes also when the answer has the same data. */
  updatedAt: () => number;
  loading: () => boolean;
  error: () => string | null;
  /** The error as the sidecar gave it. It can have a code that the text does not have. */
  reason: () => unknown;
  reload: () => void;
  poll: () => void;
}

export function cachedQuery<T>(
  key: () => unknown[],
  fetch: () => Promise<T>,
  staleTime: number | (() => StaleTime) = 10_000,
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
    // The library replaces the data and does not change it, so the proxies of its store only make each read slow.
    data: () => unwrap(q.data ?? null),
    updatedAt: () => q.dataUpdatedAt,
    loading: () => q.isLoading,
    error: () => (q.error ? errorText(q.error) : null),
    reason: () => q.error,
    reload: () => void q.refetch(),
    poll: () => void q.refetch({ cancelRefetch: false }),
  };
}

export function sparkQuery<T>(
  conn: () => Connection,
  method: string,
  params: () => Record<string, unknown>,
  staleTime: number | (() => StaleTime) = 10_000,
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

/** Makes the open previews of the files of a connection load again. With paths or keys, only the previews of these files load again. */
export function invalidatePreviews(connId: string, service: FileSystemType | ObjectStoreType, files?: string[]): void {
  const isChanged = ({ queryKey }: { queryKey: readonly unknown[] }) => {
    const { path, key } = queryKey[2] as { path?: string; key?: string };
    return !files || files.includes(path ?? key ?? "");
  };
  for (const method of ["preview", "read"]) {
    void queryClient.invalidateQueries({ queryKey: [connId, `${service}.${method}`], predicate: isChanged });
  }
}

/** Lets a running request finish. A server that is slower than the interval must also get to answer. */
export function autoRefreshConnection(connId: string): void {
  void queryClient.invalidateQueries({ queryKey: [connId] }, { cancelRefetch: false });
}

export function appParams(app: SparkApplication): Record<string, unknown> {
  const attemptId = latestAttempt(app)?.attemptId;
  return { appId: app.id, ...(attemptId ? { attemptId } : {}) };
}

/** Reads one kind of detail of an application. */
export function detailQuery<T>(
  source: { readonly conn: () => Connection; readonly app: SparkApplication },
  method: string,
  params: () => Record<string, unknown> = () => ({}),
  enabled?: () => boolean,
): Query<T> {
  return sparkQuery(source.conn, method, () => ({ ...appParams(source.app), ...params() }),
    () => appDetailStaleMs(source.app), enabled);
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
  return queryClient.query({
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
