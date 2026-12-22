import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Clock from "lucide-solid/icons/clock";
import ExternalLink from "lucide-solid/icons/external-link";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { openLink } from "../../links";
import DataTable, { type Col } from "../../components/DataTable";
import SplitPane from "../../components/SplitPane";
import PopupMenu from "../../components/PopupMenu";
import DateRangeFilter from "../../components/DateRangeFilter";
import { LABELS } from "../../spark/labels";
import { appStatus, filterApps, latestAttempt, sortApps, type SparkApplication } from "../../format";
import { liveBounds, presetRange, type DatePreset, type DateRange } from "../../daterange";
import type { Connection } from "../../connections/types";
import { connExtras } from "../../connections/params";
import { callSidecar } from "../../sidecar";
import { APPS_STALE_MS, AUTO_REFRESH_CHOICES, appDetailCached, appParams, autoRefreshSeconds, cachedQuery, DETAIL_PREFETCH_METHODS, invalidateConnection, PREFETCH_CAP, prefetchAppDetail, prefetchPlan, queryClient, setAutoRefreshSeconds, sparkUiUrl, startAutoRefresh } from "./query";
import { onRefreshRequest } from "../../refresh";
import { clearAppSelection, pendingAppSelection, setSetting, setting } from "../../store";
import { registerBreadcrumb, registerHeaderActions, unregisterHeaderChrome } from "../../breadcrumb";
import { ConsolePane, EnvironmentPane, ExecutorsPane, InfoPane, JobsPane, SqlPane, StagesPane, StoragePane } from "./panes";
import type { TabCount } from "./common";

const APP_COLUMNS: Col<SparkApplication>[] = [
  { id: "status", header: LABELS.app.status, kind: "status", accessor: appStatus, width: 110 },
  { id: "id", header: LABELS.app.id, kind: "link", accessor: (a) => a.id, width: 220 },
  { id: "name", header: LABELS.app.name, accessor: (a) => a.name, width: 220 },
  { id: "sparkUser", header: LABELS.app.user, accessor: (a) => latestAttempt(a)?.sparkUser, width: 120 },
  { id: "duration", header: LABELS.app.duration, kind: "duration", accessor: (a) => latestAttempt(a)?.duration, width: 100 },
  { id: "startTime", header: LABELS.app.startTime, kind: "date", accessor: (a) => latestAttempt(a)?.startTime, width: 170 },
  { id: "endTime", header: LABELS.app.endTime, kind: "date", accessor: (a) => latestAttempt(a)?.endTime, width: 170 },
  { id: "attemptId", header: LABELS.app.attemptId, accessor: (a) => latestAttempt(a)?.attemptId, width: 90, defaultHidden: true },
  { id: "lastUpdated", header: LABELS.app.lastUpdated, kind: "date", accessor: (a) => latestAttempt(a)?.lastUpdated, width: 170, defaultHidden: true },
  { id: "appSparkVersion", header: LABELS.app.sparkVersion, accessor: (a) => latestAttempt(a)?.appSparkVersion, width: 140, defaultHidden: true },
];

const LIMITS = [
  { label: "50", value: 50 },
  { label: "100", value: 100 },
  { label: "500", value: 500 },
  { label: "All", value: null },
] as const;

const STATE_CHOICES = ["RUNNING", "COMPLETED"] as const;
const DETAIL_TABS = ["Console", "Info", "Jobs", "Stages", "Executors", "Environment", "Storage", "SQL"] as const;

type DetailTab = (typeof DETAIL_TABS)[number];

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
  const [autoRefresh, setAutoRefresh] = createSignal(autoRefreshSeconds(conn().id));
  const [selected, setSelected] = createSignal<SparkApplication | null>(null);
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Info");
  const [jumpStage, setJumpStage] = createSignal<number | null>(null);
  const [jumpJob, setJumpJob] = createSignal<number | null>(null);
  const [openMenu, setOpenMenu] = createSignal<"states" | "limit" | "refresh" | null>(null);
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

  const apps = cachedQuery<SparkApplication[]>(
    () => [conn().id, "spark.applications", {
      started: rangeKey(started()), finished: rangeKey(finished()), states: [...states()].sort(), limit: limit(),
    }],
    () => callSidecar<SparkApplication[]>(
      "spark.applications", { baseUrl: conn().url, ...connExtras(conn()), ...appsParams() }, conn().id),
    APPS_STALE_MS,
  );

  createEffect(() => {
    const list = apps.data() ?? [];
    const current = untrack(selected);
    if (!current) return;
    const fresh = list.find((a) => a.id === current.id);
    if (fresh && fresh !== current) setSelected(fresh);
  });

  createEffect(() => {
    const want = pendingAppSelection(props.conn.id);
    if (!want) return;
    const app = (apps.data() ?? []).find((a) => a.id === want);
    if (app) {
      setSelected(app);
      clearAppSelection(props.conn.id);
    }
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
      const d = queryClient.getQueryData([c.id, method, appParams(app)]) as { status?: string }[] | undefined;
      const running = tab === "Jobs" || tab === "Stages" ? (d ?? []).filter((x) => x.status === "RUNNING").length : 0;
      upd[tab] = d ? { total: d.length, running } : undefined;
    }
    setCounts((prev) => ({ ...prev, ...upd }));
  }

  const prefetchSig = createMemo(
    () => `${selected()?.id ?? ""}|${filtered().map((a) => a.id).join(",")}`,
  );
  let prefetchGen = 0;
  createEffect(() => {
    prefetchSig();
    const app = selected();
    if (!app) return;
    recount();
    const gen = ++prefetchGen;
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
      const plan = prefetchPlan(list, app.id, cached, PREFETCH_CAP);
      const cursor = { i: 0 };
      const worker = async () => {
        while (alive() && cursor.i < plan.length) {
          const id = plan[cursor.i++];
          const other = list.find((a) => a.id === id);
          if (!other) continue;
          for (const m of DETAIL_PREFETCH_METHODS) {
            if (!alive()) return;
            await prefetchAppDetail(c, other, m).catch(() => undefined);
          }
        }
      };
      await Promise.all([worker(), worker()]);
    })();
  });
  onCleanup(() => { prefetchGen++; });

  function refresh() {
    invalidateConnection(conn().id);
  }

  startAutoRefresh(autoRefresh, refresh);
  const offRefresh = onRefreshRequest(props.tabKey, refresh);
  onCleanup(offRefresh);

  createEffect(() => {
    const app = selected();
    registerBreadcrumb(props.tabKey, app ? [app.id] : []);
  });
  createEffect(() => {
    registerHeaderActions(props.tabKey,
      <>
        <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>
        <button onClick={menuAt("refresh")} title="Auto-refresh" class="icon-btn labeled">
          <Clock size={14} />
          <span>{autoRefresh() === 0 ? "Auto-refresh: Off" : `Every ${autoRefresh()} s`}</span>
          <ChevronDown size={12} />
        </button>
        <button class="icon-btn" title="Open in browser" onClick={() => void openLink(props.conn.url ?? "")}>
          <ExternalLink />
        </button>
      </>,
    );
  });
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  function jumpToStage(stageId: number) {
    setDetailTab("Stages");
    setJumpStage(stageId);
  }

  function jumpToJob(jobId: number) {
    setDetailTab("Jobs");
    setJumpJob(jobId);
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

  function setAutoRefreshValue(v: number) {
    setAutoRefresh(v);
    setAutoRefreshSeconds(conn().id, v);
  }

  function menuAt(key: "states" | "limit" | "refresh") {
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
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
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
      <Show when={openMenu() === "refresh"}>
        <PopupMenu
          x={menuPos().x} y={menuPos().y}
          onClose={() => setOpenMenu(null)}
          items={AUTO_REFRESH_CHOICES.map((c) => ({
            label: c.label,
            checked: autoRefresh() === c.seconds,
            onClick: () => setAutoRefreshValue(c.seconds),
          }))}
        />
      </Show>
      <SplitPane
        direction="vertical"
        persistKey={`apps:${conn().id}`}
        defaultRatio={0.45}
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
            emptyText="No applications"
            selectedKey={selected()?.id ?? null}
            onSelect={(app) => setSelected(app)}
            rowMenu={(app) => [
              {
                label: "Open in Spark UI",
                onClick: () => void openLink(sparkUiUrl(props.conn, app)),
              },
            ]}
          />
        }
        second={
          <Show when={selected()} fallback={<div class="nothing">{LABELS.nothingSelected}</div>}>
            {(app) => (
              <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
                <div class="detail-header">
                  <span class="app-name">{app().name}</span>
                  <span class="app-id">{app().id}</span>
                </div>
                <div class="subtabs">
                  <For each={DETAIL_TABS}>
                    {(tab) => (
                      <div class={`subtab ${detailTab() === tab ? "active" : ""}`} onClick={() => setDetailTab(tab)}>
                        <span class="subtab-label">{tab}</span>
                        <Show when={counts()[tab]}>
                          {(c) => (
                            <span class="subtab-count" aria-label={countAria(tab, c())} title={countAria(tab, c())}>
                              <Show when={c().running > 0}><i class="dot running" /></Show>
                              {c().running > 0 ? `${c().running} / ${c().total}` : c().total}
                            </span>
                          )}
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
                <Show when={app().id} keyed>
                  {(_appId) => (
                    <>
                <Show when={detailTab() === "Console"}><ConsolePane conn={conn} app={app()} /></Show>
                <Show when={detailTab() === "Info"}><InfoPane conn={conn} app={app()} /></Show>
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
                    onJumped={() => setJumpStage(null)}
                    onCounts={(u) => setCounts((c) => ({ ...c, ...u }))}
                  />
                </Show>
                <Show when={detailTab() === "Executors"}>
                  <ExecutorsPane conn={conn} app={app()} onCounts={(u) => setCounts((c) => ({ ...c, ...u }))} />
                </Show>
                <Show when={detailTab() === "Environment"}><EnvironmentPane conn={conn} app={app()} /></Show>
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
