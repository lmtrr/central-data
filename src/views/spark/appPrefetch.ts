import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { runningCount, type TabCount } from "./common";
import { appDetailCached, appParams, DETAIL_PREFETCH_METHODS, prefetchAppDetail, prefetchPlan, queryClient } from "./query";

export type TabCounts = Record<string, TabCount | undefined>;

const COUNTED_DETAILS = [
  ["Jobs", "spark.jobs"],
  ["Stages", "spark.stages"],
  ["Executors", "spark.executors"],
  ["SQL", "spark.sql"],
] as const;

/** Loads the details of the selected application and its neighbors, and counts the items for the tabs. */
export function createAppPrefetch(
  conn: () => Connection, selected: () => SparkApplication | null, listed: () => SparkApplication[],
) {
  const [counts, setCounts] = createSignal<TabCounts>({});
  const addCounts = (update: TabCounts) => setCounts((previous) => ({ ...previous, ...update }));

  function recount() {
    const app = selected();
    if (!app) return;
    addCounts(Object.fromEntries(COUNTED_DETAILS.map(([tab, method]) => {
      const items = queryClient.getQueryData<{ status?: string }[]>([conn().id, method, appParams(app)]);
      return [tab, items && { total: items.length, running: runningCount(items) }];
    })));
  }

  let generation = 0;
  onCleanup(() => { generation++; });

  async function prefetch(app: SparkApplication, isCurrent: () => boolean) {
    const server = conn();
    const load = (target: SparkApplication, method: string) => prefetchAppDetail(server, target, method).catch(() => undefined);
    await Promise.all(DETAIL_PREFETCH_METHODS.map((method) => load(app, method)));
    if (!isCurrent()) return;
    recount();
    const cached = new Set(listed().filter((a) => appDetailCached(server.id, a)).map((a) => a.id));
    const requests = prefetchPlan(listed(), app.id, cached)
      .flatMap((neighbor) => DETAIL_PREFETCH_METHODS.map((method) => ({ neighbor, method })));
    for (const { neighbor, method } of requests) {
      if (!isCurrent()) return;
      await load(neighbor, method);
    }
  }

  // A refresh gives new objects for the same applications.
  const shownIds = createMemo(() => `${selected()?.id ?? ""}|${listed().map((a) => a.id).join(",")}`);
  createEffect(() => {
    shownIds();
    const current = ++generation;
    const app = selected();
    if (!app) return;
    recount();
    void prefetch(app, () => current === generation);
  });

  return { counts, addCounts };
}
