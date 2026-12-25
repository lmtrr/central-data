import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { openLink } from "../../links";
import FilterInput from "../../components/FilterInput";
import DataTable, { type Col } from "../../components/DataTable";
import DetailHeader from "../../components/DetailHeader";
import SplitPane from "../../components/SplitPane";
import Tabs from "../../components/Tabs";
import PopupMenu from "../../components/PopupMenu";
import DateRangeFilter from "../../components/DateRangeFilter";
import { LABELS } from "../../spark/labels";
import { attemptDuration, appStatus, filterApps, latestAttempt, sortApps, statusLabel, type SparkApplication } from "../../format";
import { liveBounds, presetRange, type DatePreset, type DateRange } from "../../daterange";
import type { Connection } from "../../connections/types";
import { connExtras } from "../../connections/params";
import { callSidecar } from "../../sidecar";
import { createServerSignal, serverAddress } from "../serverSignal";
import { APPS_STALE_MS, appDetailCached, appParams, CACHE_MS, cacheMs, DETAIL_PREFETCH_METHODS, invalidateConnection, prefetchAppDetail, prefetchPlan, queryClient, queryFrom, sparkUiUrl } from "./query";
import { setSetting, setting } from "../../store";
import { clearAppSelection, pendingAppSelection } from "../../viewRequests";
import { reportError } from "../../status";
import { useMonitorActions } from "../../components/MonitorActions";
import { registerBreadcrumb } from "../../breadcrumb";
import { ConsolePane, EnvironmentPane, ExecutorsPane, InfoPane, JobsPane, SqlPane, StagesPane, StoragePane } from "./panes";
import { runningCount, type TabCount } from "./common";
import InsightsPane from "./InsightsPane";

const APP_COLUMNS: Col<SparkApplication>[] = [
  { id: "status", header: LABELS.app.status, kind: "status", accessor: appStatus, width: 110 },
  { id: "id", header: LABELS.app.id, kind: "link", accessor: (a) => a.id, width: 220 },
  { id: "name", header: LABELS.app.name, accessor: (a) => a.name, width: 220, flexible: true },
  { id: "sparkUser", header: LABELS.app.user, accessor: (a) => latestAttempt(a)?.sparkUser, width: 120 },
  { id: "duration", header: LABELS.app.duration, kind: "duration", accessor: (a) => attemptDuration(latestAttempt(a) ?? {}), width: 100 },
  { id: "startTime", header: LABELS.app.startTime, kind: "date", accessor: (a) => latestAttempt(a)?.startTime, width: 170 },
  { id: "endTime", header: LABELS.app.endTime, kind: "date", accessor: (a) => latestAttempt(a)?.endTime, width: 170 },
  { id: "attemptId", header: LABELS.app.attemptId, accessor: (a) => latestAttempt(a)?.attemptId, width: 90, defaultHidden: true },
  { id: "lastUpdated", header: LABELS.app.lastUpdated, kind: "date", accessor: (a) => latestAttempt(a)?.lastUpdated, width: 170, defaultHidden: true },
  { id: "appSparkVersion", header: LABELS.app.sparkVersion, accessor: (a) => latestAttempt(a)?.appSparkVersion, width: 140, defaultHidden: true },
];

const APPS_METHOD = "spark.applications";

const LIMITS = [
  { label: "50", value: 50 },
  { label: "100", value: 100 },
  { label: "500", value: 500 },
  { label: "All", value: null },
] as const;

const STATE_CHOICES = ["RUNNING", "COMPLETED"] as const;
const DETAIL_TABS = ["Console", "Info", "Insights", "Jobs", "Stages", "Executors", "Environment", "Storage", "SQL"] as const;

type DetailTab = (typeof DETAIL_TABS)[number];

/** No application means that the server does not know the ID. */
interface FoundApplication { app: SparkApplication | null }

const applicationQuery = (conn: Connection, appId: string) => ({
  queryKey: [conn.id, "spark.application", { appId }, serverAddress(conn)],
  queryFn: async (): Promise<FoundApplication> => ({
    app: await callSidecar<SparkApplication | null>(
      "spark.application", { baseUrl: conn.url, ...connExtras(conn), appId }, conn.id) ?? null,
  }),
});

export default function SparkConnectionView(props: { conn: Connection; tabKey: string; active?: boolean }) {
  const conn = () => props.conn;
  const [filter, setFilter] = createSignal("");
  const [states, setStates] = createSignal<Set<"RUNNING" | "COMPLETED">>(
    new Set(setting(`states:${conn().id}`, ["RUNNING", "COMPLETED"])),
  );
  const [limit, setLimit] = createSignal<number | null>(setting(`limit:${conn().id}`, 100));
  const savedRange = (key: string) =>
    setting<{ preset: DatePreset; from: number | null; to: number | null }>(
      key, { preset: "any", from: null, to: null });
  const [started, setStarted] = createSignal<DateRange>(
    presetRange(savedRange(`started:${conn().id}`).preset, Date.now(),
      savedRange(`started:${conn().id}`).from, savedRange(`started:${conn().id}`).to),
  );
  const [finished, setFinished] = createSignal<DateRange>(
    presetRange(savedRange(`finished:${conn().id}`).preset, Date.now(),
      savedRange(`finished:${conn().id}`).from, savedRange(`finished:${conn().id}`).to),
  );
  const [selected, setSelected] = createServerSignal<SparkApplication | null>(conn, null);
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Info");
  const [jumpStage, setJumpStage] = createSignal<number | null>(null);
  const [jumpAttempt, setJumpAttempt] = createSignal<number>();
  const [jumpJob, setJumpJob] = createSignal<number | null>(null);
  const logExecutor = createSignal<string | null>(null);
  const [openMenu, setOpenMenu] = createSignal<"states" | "limit" | null>(null);
  const [menuPos, setMenuPos] = createSignal({ x: 0, y: 0 });
  const [counts, setCounts] = createSignal<Record<string, TabCount | undefined>>({});

  // The cache key holds the preset name, not its timestamps. The timestamps change at each request.
  const rangeKey = (r: DateRange) => (r.preset === "custom" ? { from: r.from, to: r.to } : r.preset);

  function appsParams(): Record<string, unknown> {
    const params: Record<string, unknown> = {};
    const now = Date.now();
    const s = liveBounds(started(), now);
    if (s.from != null) params.minDate = s.from;
    if (s.to != null) params.maxDate = s.to;
    const f = liveBounds(finished(), now);
    if (f.from != null) params.minEndDate = f.from;
    if (f.to != null) params.maxEndDate = f.to;
    if (states().size === 1) params.status = [...states()][0].toLowerCase();
    if (limit() != null) params.limit = limit();
    return params;
  }

  const appsRequest = () => ({
    started: rangeKey(started()), finished: rangeKey(finished()), states: [...states()].sort(), limit: limit(),
  });

  const hasCustomRange = () => [started(), finished()].some((range) => range.preset === "custom");

  const apps = queryFrom<SparkApplication[]>(() => ({
    queryKey: [conn().id, APPS_METHOD, appsRequest()],
    queryFn: () => callSidecar<SparkApplication[]>(
      APPS_METHOD, { baseUrl: conn().url, ...connExtras(conn()), ...appsParams() }, conn().id),
    staleTime: APPS_STALE_MS,
    // Each edit of a custom range makes a new key, so these lists must not stay in the cache.
    gcTime: hasCustomRange() ? CACHE_MS : cacheMs(APPS_METHOD),
  }));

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
    if (app?.id !== selected()?.id) {
      setJumpStage(null);
      setJumpJob(null);
      logExecutor[1](null);
    }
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
    const want = pendingAppSelection(props.conn.id);
    if (!want || apps.loading()) return;
    const app = (apps.data() ?? []).find((a) => a.id === want);
    clearAppSelection(props.conn.id);
    if (app) select(app);
    else void untrack(() => findAndSelect(want));
  });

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

  const COUNTED_DETAILS: [DetailTab, string][] = [
    ["Jobs", "spark.jobs"],
    ["Stages", "spark.stages"],
    ["Executors", "spark.executors"],
    ["SQL", "spark.sql"],
  ];

  function recount() {
    const app = selected();
    if (!app) return;
    const c = conn();
    const upd: Record<string, TabCount | undefined> = {};
    for (const [tab, method] of COUNTED_DETAILS) {
      const d = queryClient.getQueryData<{ status?: string }[]>([c.id, method, appParams(app)]);
      upd[tab] = d ? { total: d.length, running: runningCount(d) } : undefined;
    }
    setCounts((prev) => ({ ...prev, ...upd }));
  }

  const prefetchSig = createMemo(
    () => `${selected()?.id ?? ""}|${filtered().map((a) => a.id).join(",")}`,
  );
  let prefetchGen = 0;
  createEffect(() => {
    prefetchSig();
    const gen = ++prefetchGen;
    const app = selected();
    if (!app) return;
    recount();
    const alive = () => gen === prefetchGen;
    void (async () => {
      const c = conn();
      await Promise.all(
        DETAIL_PREFETCH_METHODS.map((m) => prefetchAppDetail(c, app, m).catch(() => undefined)),
      );
      if (!alive()) return;
      recount();
      const list = filtered();
      const cached = new Set(list.filter((a) => appDetailCached(c.id, a)).map((a) => a.id));
      const plan = prefetchPlan(list, app.id, cached);
      for (const other of plan) {
        for (const m of DETAIL_PREFETCH_METHODS) {
          if (!alive()) return;
          await prefetchAppDetail(c, other, m).catch(() => undefined);
        }
      }
    })();
  });
  onCleanup(() => { prefetchGen++; });

  function refresh() {
    invalidateConnection(conn().id);
  }

  useMonitorActions(props.tabKey, () => conn().id, () => conn().url ?? "");

  createEffect(() => {
    const app = selected();
    registerBreadcrumb(props.tabKey, app ? [{ label: app.id }] : []);
  });

  function jumpToStage(stageId: number, attemptId?: number) {
    setDetailTab("Stages");
    setJumpAttempt(attemptId);
    setJumpStage(stageId);
  }

  function jumpToJob(jobId: number) {
    setDetailTab("Jobs");
    setJumpJob(jobId);
  }

  function openLog(executorId: string) {
    logExecutor[1](executorId);
    setDetailTab("Console");
  }

  function toggleState(s: "RUNNING" | "COMPLETED") {
    const next = new Set(states());
    if (next.has(s) && next.size === 1) return;
    if (next.has(s)) next.delete(s); else next.add(s);
    setStates(next);
    setSetting(`states:${conn().id}`, [...next]);
  }

  function setLimitValue(v: number | null) {
    setLimit(v);
    setSetting(`limit:${conn().id}`, v);
  }

  function menuAt(key: "states" | "limit") {
    return (e: MouseEvent) => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setMenuPos({ x: rect.left, y: rect.bottom + 2 });
      setOpenMenu(openMenu() === key ? null : key);
    };
  }

  const COUNT_LABELS: Partial<Record<DetailTab, string>> = {
    Jobs: "jobs", Stages: "stages", Executors: "executors", SQL: "SQL queries",
  };

  function countAria(tab: DetailTab, c: TabCount) {
    return `${c.total} ${COUNT_LABELS[tab] ?? tab.toLowerCase()}`;
  }

  return (
    <div class="editor">
      <div class="toolbar">
        <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
        <button onClick={menuAt("states")}>
          State <ChevronDown size={12} />
        </button>
        <button onClick={menuAt("limit")}>
          Limit: {LIMITS.find((l) => l.value === limit())?.label ?? "All"} <ChevronDown size={12} />
        </button>
        <DateRangeFilter label="Started" settingKey={`started:${conn().id}`} onChange={(r) => { setStarted(r); }} />
        <DateRangeFilter label="Finished" settingKey={`finished:${conn().id}`} onChange={(r) => { setFinished(r); }} />
      </div>
      <Show when={openMenu() === "states"}>
        <PopupMenu
          x={menuPos().x} y={menuPos().y}
          onClose={() => setOpenMenu(null)}
          items={STATE_CHOICES.map((s) => ({
            label: s === "RUNNING" ? "Running" : "Completed",
            checked: states().has(s),
            onClick: () => toggleState(s),
          }))}
        />
      </Show>
      <Show when={openMenu() === "limit"}>
        <PopupMenu
          x={menuPos().x} y={menuPos().y}
          onClose={() => setOpenMenu(null)}
          items={LIMITS.map((l) => ({
            label: l.label,
            checked: limit() === l.value,
            onClick: () => setLimitValue(l.value),
          }))}
        />
      </Show>
      <SplitPane
        direction="vertical"
        persistKey={`apps:${conn().id}`}
        defaultRatio={0.45}
        open={!!selected()}
        onClose={() => select(null)}
        first={
          <DataTable
            tableKey={`spark-apps:${conn().id}`}
            data={filtered()}
            columns={APP_COLUMNS}
            initialSorting={[{ id: "startTime", desc: true }]}
            rowKey={(a) => a.id}
            loading={apps.loading()}
            error={apps.error()}
            onRetry={refresh}
            emptyText={emptyText()}
            selectedKey={selected()?.id ?? null}
            onSelect={select}
            rowMenu={(app) => [
              {
                label: "Open in Spark UI",
                onClick: () => void openLink(sparkUiUrl(props.conn, app)),
              },
            ]}
          />
        }
        second={
          <Show when={selected()}>
            {(app) => (
              <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
                <DetailHeader
                  name={app().name}
                  id={app().id}
                  note={isUnlisted() ? `${statusLabel(appStatus(app()))}, not in the list` : undefined}
                />
                <Tabs tabs={DETAIL_TABS} active={detailTab()} onSelect={setDetailTab} badge={(tab) => (
                  <Show when={counts()[tab]}>
                    {(c) => (
                      <span class="subtab-count" aria-label={countAria(tab, c())} title={countAria(tab, c())}>
                        <Show when={c().running > 0}><i class="dot running" /></Show>
                        {c().running > 0 ? `${c().running} / ${c().total}` : c().total}
                      </span>
                    )}
                  </Show>
                )} />
                <Show when={app().id} keyed>
                  {(_appId) => (
                    <>
                <Show when={detailTab() === "Console"}><ConsolePane conn={conn} app={app()} executor={logExecutor} /></Show>
                <Show when={detailTab() === "Info"}><InfoPane conn={conn} app={app()} /></Show>
                <Show when={detailTab() === "Insights"}><InsightsPane conn={conn} app={app()} onStageClick={jumpToStage} onLogOpen={openLog} /></Show>
                <Show when={detailTab() === "Jobs"}>
                  <JobsPane
                    conn={conn}
                    app={app()}
                    jumpTo={jumpJob}
                    onJumped={() => setJumpJob(null)}
                    onStageClick={jumpToStage}
                    onCounts={(u) => setCounts((c) => ({ ...c, ...u }))}
                  />
                </Show>
                <Show when={detailTab() === "Stages"}>
                  <StagesPane
                    conn={conn}
                    app={app()}
                    jumpTo={jumpStage}
                    jumpAttempt={jumpAttempt}
                    onJumped={() => setJumpStage(null)}
                    onLogOpen={openLog}
                    onCounts={(u) => setCounts((c) => ({ ...c, ...u }))}
                  />
                </Show>
                <Show when={detailTab() === "Executors"}>
                  <ExecutorsPane conn={conn} app={app()} onLogOpen={openLog} onCounts={(u) => setCounts((c) => ({ ...c, ...u }))} />
                </Show>
                <Show when={detailTab() === "Environment"}><EnvironmentPane conn={conn} app={app()} applications={filtered()} /></Show>
                <Show when={detailTab() === "Storage"}><StoragePane conn={conn} app={app()} /></Show>
                <Show when={detailTab() === "SQL"}>
                  <SqlPane conn={conn} app={app()} onJobClick={jumpToJob} onCounts={(u) => setCounts((c) => ({ ...c, ...u }))} />
                </Show>
                    </>
                  )}
                </Show>
              </div>
            )}
          </Show>
        }
      />
    </div>
  );
}
