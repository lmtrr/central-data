import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import ExternalLink from "lucide-solid/icons/external-link";
import X from "lucide-solid/icons/x";
import { openLink } from "../links";
import FilterInput from "../components/FilterInput";
import DataTable from "../components/DataTable";
import DetailGrid from "../components/DetailGrid";
import { useMonitorActions } from "../components/MonitorActions";
import OpenInSpark from "../components/OpenInSpark";
import DetailHeader from "../components/DetailHeader";
import Segmented from "../components/Segmented";
import SplitPane from "../components/SplitPane";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import type { Connection } from "../connections/types";
import { formatBytes, formatUsage } from "../format";
import { connExtras } from "../connections/params";
import { confirmDialog } from "../dialogs";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { followAppSelection } from "./appSelection";
import { followStop } from "./followStop";
import YarnMoveDialog from "./yarn/YarnMoveDialog";
import YarnLogs from "./yarn/YarnLogs";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";
import {
  clusterUse, megabytes, NODE_COLUMNS, nodeProblem, type PickedQueue, pickQueue, QUEUE_COLUMNS, type YarnMetrics, type YarnNode, type YarnQueue,
} from "./yarn/cluster";
import {
  APP_COLUMNS, APP_STATES, appDetails, type AppStateFilter, inState, isActive, isSpark, type YarnApp,
} from "./yarn/applications";
import { Attempts } from "./yarn/Attempts";

const TABS = ["Applications", "Nodes", "Queues"] as const;
type Tab = (typeof TABS)[number];
const DETAIL_TABS = ["Details", "Logs", "Attempts"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

export default function YarnView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<Tab>("Applications");
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Details");
  const [filter, setFilter] = createSignal("");
  const [nodeFilter, setNodeFilter] = createSignal("");
  const [queueFilter, setQueueFilter] = createSignal("");
  const [queue, setQueue] = createServerSignal<PickedQueue | null>(conn, null);
  const [stateFilter, setStateFilter] = createSignal<AppStateFilter>("All");
  const [selectedId, setSelectedId] = createServerSignal<string | null>(conn, null);
  const [moved, setMoved] = createServerSignal<YarnApp | null>(conn, null);

  const apps = sparkQuery<YarnApp[]>(conn, "yarn.applications", () => ({}), APPS_STALE_MS);
  const metrics = sparkQuery<YarnMetrics>(conn, "yarn.metrics", () => ({}), APPS_STALE_MS);
  const nodes = sparkQuery<YarnNode[]>(conn, "yarn.nodes", () => ({}), APPS_STALE_MS, () => tab() === "Nodes");
  const scheduler = sparkQuery<{ queues: YarnQueue[] }>(conn, "yarn.scheduler", () => ({}), APPS_STALE_MS, () => tab() === "Queues");
  const shownApps = createMemo(() => (apps.data() ?? []).filter((a) =>
    inState(a, stateFilter()) && (!queue() || queue()!.names.has(a.queue ?? ""))));
  const selected = createMemo(() => (apps.data() ?? []).find((a) => a.id === selectedId()) ?? null);
  forgetMissingRow({ list: apps.data, selectedId, row: selected, clear: () => setSelectedId(null) });

  followAppSelection({
    connId: () => conn().id,
    query: apps,
    applications: (list) => list,
    service: "YARN",
    select: (id) => {
      setStateFilter("All");
      setTab("Applications");
      setFilter("");
      setQueue(null);
      setSelectedId(id);
    },
  });

  const summary = createMemo<Metric[]>(() => {
    const m = metrics.data();
    if (!m) return [];
    const use = clusterUse(m);
    return [
      { label: "Running apps", value: String(m.appsRunning ?? 0) },
      { label: "Pending apps", value: String(m.appsPending ?? 0) },
      {
        label: "Memory", value: formatUsage(megabytes(use.usedMB), megabytes(use.totalMB), formatBytes) ?? "—",
        used: megabytes(use.usedMB), total: megabytes(use.totalMB),
      },
      {
        label: "VCores", value: `${use.usedCores ?? 0} / ${use.totalCores ?? 0}`,
        used: use.usedCores, total: use.totalCores,
      },
      { label: "Containers", value: String(use.containers ?? 0) },
      { label: "Nodes", value: `${m.activeNodes ?? 0} / ${m.totalNodes ?? 0}` },
      ...nodeProblem("Unhealthy nodes", m.unhealthyNodes),
      ...nodeProblem("Lost nodes", m.lostNodes),
    ];
  });

  function showApplications(path: string) {
    setQueue(pickQueue(path, scheduler.data()?.queues ?? []));
    setStateFilter("All");
    setFilter("");
    setTab("Applications");
  }

  function openLogs(appId: string) {
    setSelectedId(appId);
    setDetailTab("Logs");
  }

  function refresh() {
    invalidateConnection(conn().id);
  }

  const removed = new AbortController();
  onCleanup(() => removed.abort());

  async function stopApp(app: YarnApp) {
    const confirmed = await confirmDialog({
      title: `Stop "${app.name || app.id}"?`,
      message: `YARN stops ${app.id} and all its containers. You cannot undo this.`,
      confirmLabel: "Stop application",
      danger: true,
    });
    if (!confirmed) return;
    const stoppedOn = conn();
    try {
      await runTask(`Stopping ${app.id}…`, () => callSidecar(
        "yarn.application.kill", { baseUrl: stoppedOn.url, ...connExtras(stoppedOn), appId: app.id }, stoppedOn.id));
      reportSuccess(`YARN accepted the request to stop ${app.id}`);
      void followStop({
        conn, stoppedOn, signal: removed.signal,
        isActive: () => (apps.data() ?? []).some((a) => a.id === app.id && isActive(a)),
      });
    } catch (e) {
      reportError(e);
    }
    refresh();
  }

  useMonitorActions(props.tabKey, () => conn().id, () => `${(conn().url ?? "").replace(/\/+$/, "")}/cluster`);

  return (
    <div class="editor">
      <Show when={metrics.error()}>
        <div class="error-banner"><span class="msg">{metrics.error()}</span><button onClick={metrics.reload}>Retry</button></div>
      </Show>
      <Show when={summary().length > 0}><SummaryStrip metrics={summary()} /></Show>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} badge={(t) => (
        <Show when={t === "Applications" && apps.data()}>
          {(list) => <span class="subtab-count">{list().length}</span>}
        </Show>
      )} />
      <Show when={tab() === "Applications"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
          <Segmented label="State" choices={APP_STATES} value={stateFilter()} onPick={setStateFilter} />
          <Show when={queue()}>
            {(picked) => (
              <button title="Show the applications of all queues" onClick={() => setQueue(null)}>
                Queue: {picked().path} <X size={13} />
              </button>
            )}
          </Show>
        </div>
        <SplitPane
          direction="vertical"
          persistKey={`yarn-apps:${conn().id}`}
          defaultRatio={0.55}
          open={!!selected()}
          onClose={() => setSelectedId(null)}
          first={
            <DataTable
              tableKey={`yarn-apps:${conn().id}`}
              data={shownApps()}
              columns={APP_COLUMNS}
              initialSorting={[{ id: "startedTime", desc: true }]}
              rowKey={(a) => a.id}
              loading={apps.loading()}
              error={apps.error()}
              onRetry={refresh}
              emptyText={apps.data()?.length ? "No applications match the filters" : "No applications"}
              filter={filter()}
              selectedKey={selectedId()}
              onSelect={(a) => setSelectedId(a.id)}
              rowMenu={(a) => [
                { label: "Open Logs", onClick: () => openLogs(a.id) },
                { label: "Open Tracking URL", disabled: !a.trackingUrl, onClick: () => void openLink(a.trackingUrl!) },
                { label: "Move to Queue…", disabled: !isActive(a), onClick: () => setMoved(a) },
                { label: "Stop Application…", danger: true, disabled: !isActive(a), onClick: () => void stopApp(a) },
              ]}
            />
          }
          second={
            <Show when={selected()}>
              {(app) => (
                <div class="pane">
                  <DetailHeader name={app().name || app().id} id={app().id}>
                    <Show when={isSpark(app())}><OpenInSpark appId={app().id} /></Show>
                    <Show when={app().trackingUrl}>
                      {(url) => <button onClick={() => void openLink(url())}><ExternalLink size={13} /> Open tracking URL</button>}
                    </Show>
                    <Show when={isActive(app())}>
                      <button class="danger" onClick={() => void stopApp(app())}><CircleStop size={13} /> Stop</button>
                    </Show>
                  </DetailHeader>
                  <Tabs tabs={DETAIL_TABS} active={detailTab()} onSelect={setDetailTab} />
                  <Show when={detailTab() === "Attempts"}><Attempts conn={conn} appId={app().id} /></Show>
                  <Show when={detailTab() === "Logs"}>
                    <YarnLogs conn={conn} appId={app().id} user={app().user} active={isActive(app())} />
                  </Show>
                  <Show when={detailTab() === "Details"}><DetailGrid rows={appDetails(app())} /></Show>
                </div>
              )}
            </Show>
          }
        />
      </Show>
      <Show when={tab() === "Nodes"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter nodes" value={nodeFilter()} onChange={setNodeFilter} />
        </div>
        <DataTable
          tableKey={`yarn-nodes:${conn().id}`}
          data={nodes.data() ?? []}
          columns={NODE_COLUMNS}
          rowKey={(n) => n.id}
          loading={nodes.loading()}
          error={nodes.error()}
          onRetry={nodes.reload}
          emptyText="No nodes"
          filter={nodeFilter()}
        />
      </Show>
      <Show when={tab() === "Queues"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter queues" value={queueFilter()} onChange={setQueueFilter} />
        </div>
        <DataTable
          tableKey={`yarn-queues:${conn().id}`}
          data={scheduler.data()?.queues ?? []}
          columns={QUEUE_COLUMNS}
          rowKey={(q) => q.path}
          loading={scheduler.loading()}
          error={scheduler.error()}
          onRetry={scheduler.reload}
          emptyText="No queues"
          filter={queueFilter()}
          onOpen={(q) => showApplications(q.path)}
          rowMenu={(q) => [{ label: "Show Applications", onClick: () => showApplications(q.path) }]}
        />
      </Show>
      <Show when={moved()}>
        {(application) => <YarnMoveDialog conn={conn()} app={application()} onClose={() => setMoved(null)} />}
      </Show>
    </div>
  );
}
