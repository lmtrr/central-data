import { createMemo, For, Show } from "solid-js";
import FolderOpen from "lucide-solid/icons/folder-open";
import Import from "lucide-solid/icons/import";
import Plus from "lucide-solid/icons/plus";
import { requestAddConnection } from "../addConnection";
import { MenuIcon } from "../components/AddConnectionMenu";
import TypeIcon from "../components/TypeIcon";
import { childConnections, childGroups, groupPath, type SortMode } from "../connections/groups";
import { flatMenu } from "../connections/menu";
import { runImport } from "../connections/transferActions";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { openLocalFile } from "../openFile";
import { openConnectionTab, recentConnections, setting, state } from "../store";

const POPULAR_SERVICES = ["spark-history", "zeppelin", "yarn", "hdfs", "hive", "kafka", "s3", "flink"];

interface Section {
  path?: string;
  connections: Connection[];
}

function urlHost(address = ""): string {
  try {
    return new URL(address.includes("://") ? address : `http://${address}`).host;
  } catch {
    return "";
  }
}

/** The text has no user name and no password, also when the saved address has them. */
function shortAddress(conn: Connection): string {
  switch (conn.type) {
    case "kafka": return urlHost(conn.kafka?.bootstrapServers?.split(",")[0].trim());
    case "hive": return urlHost(conn.hive?.uri?.split(",")[0].trim());
    case "sftp": return conn.sftp?.sshHost?.split("@").pop() ?? "";
    case "local": return conn.local?.folder ?? "";
    case "glue": return conn.glue?.region ?? "";
    case "emr": return conn.emr?.region ?? "";
    case "s3": return conn.s3?.bucket ?? "";
    case "azure": return conn.azure?.container ?? "";
    default: return urlHost(conn.url);
  }
}

function groupSections(parentId: string | null, sort: SortMode): Section[] {
  return childGroups(state.groups, parentId, sort).flatMap((group) => [
    { path: groupPath(state.groups, group.id), connections: childConnections(state.connections, state.groups, group.id, sort) },
    ...groupSections(group.id, sort),
  ]);
}

function ConnectionCard(props: { conn: Connection }) {
  const disabled = () => props.conn.enabled === false;
  const meta = () => [CONNECTION_TYPE_LABELS[props.conn.type], shortAddress(props.conn)].filter(Boolean).join(" · ");
  return (
    <button class={`conn-card ${disabled() ? "disabled" : ""}`} onClick={() => openConnectionTab(props.conn)}>
      <span class="conn-card-icon" aria-hidden="true"><TypeIcon type={props.conn.type} /></span>
      <span class="conn-card-text">
        <span class="conn-card-name" title={props.conn.name}>{props.conn.name}</span>
        <span class="conn-card-meta" title={meta()}>{meta()}</span>
      </span>
      <Show when={disabled()}><span class="disabled-tag">Disabled</span></Show>
    </button>
  );
}

function CardGrid(props: { connections: Connection[] }) {
  return (
    <div class="home-grid">
      <For each={props.connections}>{(conn) => <ConnectionCard conn={conn} />}</For>
    </div>
  );
}

function Actions() {
  return (
    <div class="welcome-actions">
      <button class="primary" onClick={() => requestAddConnection()}><Plus size={14} /> Add connection</button>
      <button onClick={() => void openLocalFile()}><FolderOpen size={14} /> Open file</button>
      <Show when={state.connections.length === 0}>
        <button onClick={() => void runImport()}><Import size={14} /> Import connections</button>
      </Show>
    </div>
  );
}

function ShortcutHints() {
  return (
    <div class="welcome-keys">
      <span>Search<span class="kbd">⌘K</span></span>
      <span>Sidebar<span class="kbd">⌘B</span></span>
      <span>Refresh<span class="kbd">⌘R</span></span>
    </div>
  );
}

function Welcome() {
  const services = flatMenu("").filter((item) => POPULAR_SERVICES.includes(item.id))
    .sort((a, b) => POPULAR_SERVICES.indexOf(a.id) - POPULAR_SERVICES.indexOf(b.id));
  return (
    <div class="welcome">
      <h1 class="welcome-title">Central Data</h1>
      <div class="welcome-hint">Connect to a data service, or open a local data file.</div>
      <Actions />
      <section class="welcome-services">
        <h2 class="home-heading">Popular services</h2>
        <div class="service-grid">
          <For each={services}>
            {(item) => (
              <button onClick={() => requestAddConnection(item.id)}>
                <span class="service-icon" aria-hidden="true"><MenuIcon icon={item.icon} /></span>
                {item.label}
              </button>
            )}
          </For>
        </div>
      </section>
      <ShortcutHints />
    </div>
  );
}

function ConnectionsPage() {
  const sections = createMemo(() => {
    const sort = setting<SortMode>("connectionSort", "added");
    const topLevel: Section = { connections: childConnections(state.connections, state.groups, null, sort) };
    return [topLevel, ...groupSections(null, sort)].filter(({ connections }) => connections.length > 0);
  });
  return (
    <div class="home">
      <div class="home-page">
        <div class="home-header">
          <h1 class="welcome-title">Central Data</h1>
          <Actions />
        </div>
        <Show when={recentConnections().length > 0}>
          <section aria-label="Recent">
            <h2 class="home-heading">Recent</h2>
            <CardGrid connections={recentConnections()} />
          </section>
        </Show>
        <section aria-label="All connections">
          <h2 class="home-heading">All connections</h2>
          <For each={sections()}>
            {(section) => (
              <>
                <Show when={section.path}><h3 class="home-group">{section.path}</h3></Show>
                <CardGrid connections={section.connections} />
              </>
            )}
          </For>
        </section>
        <ShortcutHints />
      </div>
    </div>
  );
}

export default function HomeView() {
  return <Show when={state.connections.length > 0} fallback={<Welcome />}><ConnectionsPage /></Show>;
}
