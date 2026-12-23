import { createMemo, For, Show } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import Import from "lucide-solid/icons/import";
import PlugZap from "lucide-solid/icons/plug-zap";
import Plus from "lucide-solid/icons/plus";
import { requestAddConnection } from "../addConnection";
import { MenuIcon } from "../components/AddConnectionMenu";
import StatusIcon from "../components/StatusIcon";
import TypeIcon from "../components/TypeIcon";
import { shortAddress } from "../connections/address";
import { childConnections, childGroups, groupPath, type SortMode } from "../connections/groups";
import { flatMenu } from "../connections/menu";
import { checkConnections, connectionCheck, isChecking } from "../connections/status";
import { runImport } from "../connections/transferActions";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { openLocalFile } from "../openFile";
import { openConnectionTab, recentConnections, setting, state } from "../store";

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

function ConnectionRow(props: { conn: Connection }) {
  const disabled = () => props.conn.enabled === false;
  const address = () => shortAddress(props.conn);
  return (
    <button class={`conn-row ${disabled() ? "disabled" : ""}`} onClick={() => openConnectionTab(props.conn)}>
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

function Actions() {
  return (
    <div class="home-actions">
      <button class="primary" onClick={() => requestAddConnection()}><Plus size={14} /> Add connection</button>
      <Show when={state.connections.length > 0}>
        <button disabled={isChecking()} onClick={() => void checkConnections(state.connections.map((c) => c.id))}>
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
              <button onClick={() => requestAddConnection(item.id)}>
                <span class="conn-icon" aria-hidden="true"><MenuIcon icon={item.icon} /></span>
                {item.label}
              </button>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}

function ConnectionsPage() {
  const sections = createMemo(() => {
    const sort = setting<SortMode>("connectionSort", "added");
    const topLevel: Section = { connections: childConnections(state.connections, state.groups, null, sort) };
    return [topLevel, ...groupSections(null, sort)].filter(({ connections }) => connections.length > 0);
  });
  const hasRecent = () => recentConnections().length > 0;
  return (
    <div class="home">
      <div class="home-header">
        <h1 class="home-title">Connections</h1>
        <Actions />
      </div>
      <div class="conn-columns" aria-hidden="true">
        <span>Name</span><span>Service</span><span>Address</span><span>Status</span>
      </div>
      <Show when={hasRecent()}>
        <section aria-label="Recent">
          <h2 class="conn-section">Recent</h2>
          <For each={recentConnections()}>{(conn) => <ConnectionRow conn={conn} />}</For>
        </section>
      </Show>
      <section aria-label="All connections">
        <Show when={hasRecent()}><h2 class="conn-section">All connections</h2></Show>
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
