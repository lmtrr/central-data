import { createMemo, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import ExternalLink from "lucide-solid/icons/external-link";
import FolderOpen from "lucide-solid/icons/folder-open";
import Import from "lucide-solid/icons/import";
import Pencil from "lucide-solid/icons/pencil";
import PlugZap from "lucide-solid/icons/plug-zap";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import { requestAddConnection, requestEditConnection } from "../addConnection";
import { MenuIcon } from "../components/AddConnectionMenu";
import type { MenuItem } from "../components/PopupMenu";
import StatusIcon from "../components/StatusIcon";
import TypeIcon from "../components/TypeIcon";
import { shortAddress, trimmedUrl } from "../connections/address";
import { childConnections, childGroups, groupPath, type SortMode } from "../connections/groups";
import { flatMenu } from "../connections/menu";
import { checkConnection, checkConnections, connectionCheck, isChecking } from "../connections/status";
import { runImport } from "../connections/transferActions";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { openContextMenu } from "../contextmenu";
import { itemIcon } from "../fileIcons";
import { openLink } from "../links";
import { openLocalFile } from "../openFile";
import { clearRecentItems, recentConnections, recentItems, removeRecentItem } from "../recentItems";
import type { OpenTab } from "../openTab";
import { connectionById, setting, state } from "../store";
import { openConnectionTab, openTab } from "../tabs";
import { parentPath } from "./fileSystemChanges";

const POPULAR_SERVICES = ["spark-history", "zeppelin", "yarn", "hdfs", "hive", "kafka", "s3", "flink"];

interface Section {
  path?: string;
  connections: Connection[];
}

function groupSections(parentId: string | null, sort: SortMode): Section[] {
  return childGroups(state.groups, parentId, sort).flatMap((group) => [
    { path: groupPath(state.groups, group.id), connections: childConnections(state.connections, state.groups, group.id, sort) },
    ...groupSections(group.id, sort),
  ]);
}

function ConnectionStatus(props: { id: string }) {
  const check = createMemo(() => connectionCheck(props.id));
  return (
    <span class="conn-status status-cell" title={check()?.text}>
      <Show when={check()}>
        {(last) => (
          <>
            <StatusIcon status={last().state} />
            <span class="conn-status-text">{last().text}</span>
          </>
        )}
      </Show>
    </span>
  );
}

const connectionMenu = (conn: Connection): MenuItem[] => [
  { label: "Open", icon: FolderOpen, onClick: () => openConnectionTab(conn) },
  { label: "Open in Browser", icon: ExternalLink, disabled: !conn.url, onClick: () => void openLink(trimmedUrl(conn)) },
  { label: "", separator: true },
  { label: "Edit Connection…", icon: Pencil, onClick: () => requestEditConnection(conn.id) },
  { label: "Test Connection", icon: PlugZap, onClick: () => void checkConnection(conn.id) },
];

function ConnectionRow(props: { conn: Connection }) {
  const disabled = () => props.conn.enabled === false;
  const address = () => shortAddress(props.conn);
  return (
    <button class={`conn-row ${disabled() ? "disabled" : ""}`} onClick={() => openConnectionTab(props.conn)}
      onContextMenu={(e) => openContextMenu(e, connectionMenu(props.conn))}>
      <span class="conn-name">
        <span class="conn-icon" aria-hidden="true"><TypeIcon type={props.conn.type} /></span>
        <span class="conn-name-text" title={props.conn.name}>{props.conn.name}</span>
        <Show when={disabled()}><span class="disabled-tag">Disabled</span></Show>
      </span>
      <span class="conn-service">{CONNECTION_TYPE_LABELS[props.conn.type]}</span>
      <span class="conn-address" title={address()}>{address()}</span>
      <ConnectionStatus id={props.conn.id} />
    </button>
  );
}

function RecentItemRow(props: { item: OpenTab }) {
  const isNote = () => props.item.kind === "note";
  const location = () =>
    isNote() ? connectionById(props.item.connectionId!)?.name : parentPath(props.item.filePath!);
  return (
    <button
      class="conn-row"
      onClick={() => openTab(props.item)}
      onContextMenu={(e) => openContextMenu(e, [
        { label: "Remove from Recent", icon: X, onClick: () => removeRecentItem(props.item.key) },
      ])}
    >
      <span class="conn-name">
        <span class="conn-icon" aria-hidden="true">
          <Show when={isNote()} fallback={<Dynamic component={itemIcon(props.item.title, false)} size={14} />}>
            <TypeIcon type="zeppelin" />
          </Show>
        </span>
        <span class="conn-name-text" title={props.item.title}>{props.item.title}</span>
      </span>
      <span class="conn-service">{isNote() ? "Note" : "File"}</span>
      <span class="conn-location" classList={{ "conn-address": !isNote() }} title={location()}>{location()}</span>
    </button>
  );
}

function RecentItems() {
  return (
    <Show when={recentItems().length > 0}>
      <section class="recent-items" aria-label="Recent notes and files">
        <div class="conn-section-header">
          <h2 class="conn-section">Recent notes and files</h2>
          <button class="link-button" aria-label="Clear recent notes and files" onClick={clearRecentItems}>Clear</button>
        </div>
        <For each={recentItems()}>{(item) => <RecentItemRow item={item} />}</For>
      </section>
    </Show>
  );
}

function Actions() {
  const hasEnabled = () => state.connections.some((c) => c.enabled !== false);
  return (
    <div class="home-actions">
      <button class="primary" onClick={(e) => requestAddConnection({ anchor: e.currentTarget })}><Plus size={14} /> Add connection</button>
      <Show when={state.connections.length > 0}>
        <button disabled={isChecking() || !hasEnabled()} onClick={() => void checkConnections(state.connections.map((c) => c.id))}>
          <PlugZap size={14} /> Check connections
        </button>
      </Show>
      <button onClick={() => void openLocalFile()}><FolderOpen size={14} /> Open file</button>
      <Show when={state.connections.length === 0}>
        <button onClick={() => void runImport()}><Import size={14} /> Import connections</button>
      </Show>
    </div>
  );
}

function Welcome() {
  const services = flatMenu("").filter((item) => POPULAR_SERVICES.includes(item.id))
    .sort((a, b) => POPULAR_SERVICES.indexOf(a.id) - POPULAR_SERVICES.indexOf(b.id));
  return (
    <div class="welcome">
      <h1 class="home-title">Central Data</h1>
      <p class="welcome-hint">Connect to a data service, or open a local data file.</p>
      <Actions />
      <section class="welcome-services">
        <h2>Services</h2>
        <div class="service-list">
          <For each={services}>
            {(item) => (
              <button onClick={() => requestAddConnection({ menuId: item.id })}>
                <span class="conn-icon" aria-hidden="true"><MenuIcon icon={item.icon} /></span>
                {item.label}
              </button>
            )}
          </For>
        </div>
      </section>
      <RecentItems />
    </div>
  );
}

function ConnectionsPage() {
  const sections = createMemo(() => {
    const sort = setting<SortMode>("connectionSort", "added");
    const topLevel: Section = { connections: childConnections(state.connections, state.groups, null, sort) };
    return [topLevel, ...groupSections(null, sort)].filter(({ connections }) => connections.length > 0);
  });
  const hasRecentConnections = () => recentConnections().length > 0;
  return (
    <div class="home">
      <div class="home-header">
        <h1 class="home-title">Connections</h1>
        <Actions />
      </div>
      <div class="conn-columns" aria-hidden="true">
        <span>Name</span><span>Service</span><span>Address</span><span>Status</span>
      </div>
      <Show when={hasRecentConnections()}>
        <section aria-label="Recent connections">
          <h2 class="conn-section">Recent connections</h2>
          <For each={recentConnections()}>{(conn) => <ConnectionRow conn={conn} />}</For>
        </section>
      </Show>
      <RecentItems />
      <section aria-label="All connections">
        <h2 class={hasRecentConnections() || recentItems().length > 0 ? "conn-section" : "visually-hidden"}>All connections</h2>
        <For each={sections()}>
          {(section) => (
            <>
              <Show when={section.path}><h3 class="conn-group">{section.path}</h3></Show>
              <For each={section.connections}>{(conn) => <ConnectionRow conn={conn} />}</For>
            </>
          )}
        </For>
      </section>
    </div>
  );
}

export default function HomeView() {
  return <Show when={state.connections.length > 0} fallback={<Welcome />}><ConnectionsPage /></Show>;
}
