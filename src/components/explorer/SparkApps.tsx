import { For, Show } from "solid-js";
import ExternalLink from "lucide-solid/icons/external-link";
import FolderOpen from "lucide-solid/icons/folder-open";
import Hash from "lucide-solid/icons/hash";
import { copyOrReport } from "../../clipboard";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { appStatus, formatTime, latestAttempt, sortApps, type SparkApplication } from "../../format";
import { openLink } from "../../links";
import { callSidecar } from "../../sidecar";
import { requestAppSelection } from "../../viewRequests";
import { APPS_STALE_MS, cachedQuery, sparkUiUrl } from "../../views/spark/query";
import type { MenuItem } from "../PopupMenu";
import StatusIcon from "../StatusIcon";
import { commonItems, openConnection, SEPARATOR, type Explorer } from "./explorer";
import { StatusRow } from "./rows";
import { indentStyle } from "./treeState";

const MAX_APPS = 20;

const appKey = (app: SparkApplication) => `app:${app.id}`;

/** The newest applications of a Spark History Server. */
export default function SparkApps(props: { explorer: Explorer; conn: Connection; depth: number }) {
  const { tree } = props.explorer;
  const apps = cachedQuery<SparkApplication[]>(
    () => [props.conn.id, "spark.applications", {}],
    () => callSidecar<SparkApplication[]>("spark.applications", { baseUrl: props.conn.url, ...connExtras(props.conn) }, props.conn.id),
    APPS_STALE_MS,
  );
  const newest = () => sortApps(apps.data() ?? []).slice(0, MAX_APPS);
  const showAllKey = () => `more:${props.conn.id}`;

  function openApp(app: SparkApplication) {
    requestAppSelection(props.conn.id, app.id);
    openConnection(props.explorer, props.conn);
  }

  const menuItems = (app: SparkApplication): MenuItem[] => [
    { label: "Open", icon: FolderOpen, onClick: () => openApp(app) },
    { label: "Open in Spark UI", icon: ExternalLink, onClick: () => void openLink(sparkUiUrl(props.conn, app)) },
    SEPARATOR,
    { label: "Copy Application ID", icon: Hash, onClick: () => copyOrReport(app.id) },
    SEPARATOR,
    ...commonItems(props.explorer, props.conn),
  ];

  return (
    <>
      <Show when={apps.loading()}>
        <StatusRow depth={props.depth} text="Loading…" />
      </Show>
      <Show when={apps.error()}>
        <StatusRow depth={props.depth} text="Failed to load applications" onRetry={() => apps.reload()} />
      </Show>
      <For each={newest()}>
        {(app) => (
          <div
            class={tree.rowClass(appKey(app))}
            role="treeitem"
            aria-selected={tree.isSelected(appKey(app))}
            title={app.name}
            style={indentStyle(props.depth)}
            data-kind="app"
            data-depth={props.depth}
            onFocus={() => tree.select(appKey(app))}
            onClick={(e) => tree.click(e, appKey(app), () => openApp(app))}
            onContextMenu={(e) => { tree.select(appKey(app)); openContextMenu(e, menuItems(app)); }}
            tabIndex={0}
          >
            <span class="tree-chev" />
            <span class="tree-ic"><StatusIcon status={appStatus(app)} /></span>
            <span class="name">{app.name}</span>
            <span class="tree-muted" title={app.id}>{formatTime(latestAttempt(app)?.startTime)}</span>
          </div>
        )}
      </For>
      <Show when={!apps.loading() && !apps.error()}>
        <div
          class={`${tree.rowClass(showAllKey())} muted`}
          role="treeitem"
          aria-selected={tree.isSelected(showAllKey())}
          style={indentStyle(props.depth)}
          data-kind="more"
          data-depth={props.depth}
          onFocus={() => tree.select(showAllKey())}
          onClick={(e) => tree.click(e, showAllKey(), () => openConnection(props.explorer, props.conn))}
          tabIndex={0}
        >
          <span class="tree-chev" /><span class="tree-ic" /><span class="name">Show all…</span>
        </div>
      </Show>
    </>
  );
}
