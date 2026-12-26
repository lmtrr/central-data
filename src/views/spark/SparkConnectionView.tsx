import { createEffect, Show } from "solid-js";
import { registerBreadcrumb } from "../../breadcrumb";
import DataTable, { type Col } from "../../components/DataTable";
import { useMonitorActions } from "../../components/MonitorActions";
import SplitPane from "../../components/SplitPane";
import type { Connection } from "../../connections/types";
import { appStatus, attemptDuration, latestAttempt, type SparkApplication } from "../../format";
import { openLink } from "../../links";
import { LABELS } from "../../spark/labels";
import AppDetail from "./AppDetail";
import { createAppList } from "./appList";
import { createAppPrefetch } from "./appPrefetch";
import { createAppSelection } from "./appSelection";
import AppToolbar from "./AppToolbar";
import { createDetailTabs } from "./detailTabs";
import { invalidateConnection, sparkUiUrl } from "./query";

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

export default function SparkConnectionView(props: { conn: Connection; tabKey: string; active?: boolean }) {
  const conn = () => props.conn;
  const list = createAppList(conn);
  const { apps, filtered } = list;
  const tabs = createDetailTabs();
  const { selected, select, isUnlisted } = createAppSelection(conn, apps, tabs.forgetItems);
  const { counts, addCounts } = createAppPrefetch(conn, selected, filtered);

  useMonitorActions(props.tabKey, () => conn().id, () => conn().url ?? "");
  createEffect(() => {
    const app = selected();
    registerBreadcrumb(props.tabKey, app ? [{ label: app.id }] : []);
  });

  return (
    <div class="editor">
      <AppToolbar conn={props.conn} list={list} />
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
            onRetry={() => invalidateConnection(conn().id)}
            emptyText={list.emptyText()}
            selectedKey={selected()?.id ?? null}
            onSelect={select}
            rowMenu={(app) => [{ label: "Open in Spark UI", onClick: () => void openLink(sparkUiUrl(props.conn, app)) }]}
          />
        }
        second={
          <Show when={selected()}>
            {(app) => (
              <AppDetail
                conn={conn}
                app={app()}
                applications={filtered()}
                isUnlisted={isUnlisted()}
                tabs={tabs}
                counts={counts()}
                onCounts={addCounts}
              />
            )}
          </Show>
        }
      />
    </div>
  );
}
