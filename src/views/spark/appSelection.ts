import { createEffect, createMemo, untrack } from "solid-js";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { callSidecar } from "../../sidecar";
import { reportError } from "../../status";
import { clearAppSelection, pendingAppSelection } from "../../viewRequests";
import { createServerSignal, serverAddress } from "../serverSignal";
import { APPS_STALE_MS, queryClient, queryFrom, type Query } from "./query";

/** No application means that the server does not know the ID. */
interface FoundApplication { app: SparkApplication | null }

const applicationQuery = (conn: Connection, appId: string) => ({
  queryKey: [conn.id, "spark.application", { appId }, serverAddress(conn)],
  queryFn: async (): Promise<FoundApplication> => ({
    app: await callSidecar<SparkApplication | null>(
      "spark.application", { baseUrl: conn.url, ...connExtras(conn), appId }, conn.id) ?? null,
  }),
});

/** The selected application. It stays selected and fresh when the filters hide it. */
export function createAppSelection(conn: () => Connection, apps: Query<SparkApplication[]>, onOtherApp: () => void) {
  const [selected, setSelected] = createServerSignal<SparkApplication | null>(conn, null);

  // The filters and the limit of the list can hide an application that the server still has.
  const isUnlisted = createMemo(() => {
    const list = apps.data();
    const app = selected();
    return !!list && !!app && !list.some((a) => a.id === app.id);
  });
  const unlisted = queryFrom<FoundApplication>(() => ({
    ...applicationQuery(conn(), selected()?.id ?? ""),
    staleTime: APPS_STALE_MS,
    enabled: isUnlisted(),
  }));

  createEffect(() => {
    const current = untrack(selected);
    const fresh = apps.data()?.find((a) => a.id === current?.id);
    if (fresh) setSelected(fresh);
  });
  createEffect(() => {
    const found = isUnlisted() && unlisted.data();
    if (!found) return;
    if (found.app) setSelected(found.app);
    // Not select: a search for a different application can run now, and its answer must stay valid.
    else setSelected(null);
  });

  // A new selection makes the answer of an earlier search out of date.
  let selectionGen = 0;

  function select(app: SparkApplication | null) {
    selectionGen++;
    if (app?.id !== selected()?.id) onOtherApp();
    setSelected(app);
  }

  async function findAndSelect(appId: string) {
    const gen = ++selectionGen;
    const server = serverAddress(conn());
    const outdated = () => gen !== selectionGen || server !== serverAddress(conn());
    try {
      const { app } = await queryClient.fetchQuery({ ...applicationQuery(conn(), appId), staleTime: 0, retry: false });
      if (outdated()) return;
      if (app) select(app);
      else reportError(`Spark History has no application ${appId}. A new application can take some time to show.`);
    } catch (e) {
      if (!outdated()) reportError(e);
    }
  }

  createEffect(() => {
    const want = pendingAppSelection(conn().id);
    if (!want || apps.loading()) return;
    const app = (apps.data() ?? []).find((a) => a.id === want);
    clearAppSelection(conn().id);
    if (app) select(app);
    else void untrack(() => findAndSelect(want));
  });

  return { selected, select, isUnlisted };
}
