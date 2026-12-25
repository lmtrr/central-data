import { createMemo, createSignal, For, Show } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FilterInput from "../../components/FilterInput";
import { formatTime, latestAttempt, type SparkApplication } from "../../format";
import type { EnvironmentInfo } from "../../spark/types";
import type { PaneProps } from "./common";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";

const ENV_SECTIONS: [keyof EnvironmentInfo, string][] = [
  ["runtime", "Runtime"],
  ["sparkProperties", "Spark properties"],
  ["hadoopProperties", "Hadoop properties"],
  ["systemProperties", "System properties"],
  ["metricsProperties", "Metrics properties"],
  ["classpathEntries", "Classpath entries"],
];

type Value = string | null | undefined;
/** The name, then one value for each application. */
type Row = [string, ...Value[]];

function sectionRows(env: EnvironmentInfo, key: keyof EnvironmentInfo): Row[] {
  if (key !== "runtime") return env[key] ?? [];
  const { javaVersion, javaHome, scalaVersion } = env.runtime;
  return [["Java version", javaVersion], ["Java home", javaHome], ["Scala version", scalaVersion]];
}

/** Keeps only the names that have a different value in the other application, or that only one application has. */
export function differentRows(rows: Row[], others: Row[]): Row[] {
  const mine = new Map(rows.map(([name, value]) => [name, value]));
  const theirs = new Map(others.map(([name, value]) => [name, value]));
  return [...new Set([...mine.keys(), ...theirs.keys()])]
    .filter((name) => mine.get(name) !== theirs.get(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => [name, mine.get(name), theirs.get(name)]);
}

function Sections(props: { rows: (key: keyof EnvironmentInfo) => Row[]; filter: string; headers?: string[]; emptyText: string }) {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const rows = createMemo(() => {
    const text = props.filter.trim().toLowerCase();
    return new Map(ENV_SECTIONS.map(([key]) =>
      [key, props.rows(key).filter((row) => row.some((cell) => cell?.toLowerCase().includes(text)))]));
  });
  const sections = createMemo(() => ENV_SECTIONS.filter(([key]) => rows().get(key)!.length > 0));
  return (
    <For each={sections()} fallback={<div class="nothing">{props.filter.trim() ? "No property matches the filter" : props.emptyText}</div>}>
      {([key, label]) => (
        <div class="kv-section">
          <button class={`head ${collapsed()[key] ? "" : "open"}`} aria-expanded={!collapsed()[key]} onClick={() => setCollapsed({ ...collapsed(), [key]: !collapsed()[key] })}>
            <ChevronRight size={13} class="disclosure" /> {label} <span class="subtab-count">{rows().get(key)!.length}</span>
          </button>
          <Show when={!collapsed()[key]}>
            <div class="kv-grid">
              <table>
                <Show when={props.headers}>
                  {(headers) => <thead><tr><th class="k">Name</th><For each={headers()}>{(name) => <th title={name}>{name}</th>}</For></tr></thead>}
                </Show>
                <tbody>
                  <For each={rows().get(key)}>
                    {([name, ...values]) => (
                      <tr>
                        <td class="k" title={name}>{name}</td>
                        <For each={values}>{(value) => <td title={value ?? undefined}>{value ?? "—"}</td>}</For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Show>
        </div>
      )}
    </For>
  );
}

const environmentQuery = (conn: PaneProps["conn"], app: () => SparkApplication) =>
  sparkQuery<EnvironmentInfo>(conn, "spark.environment", () => appParams(app()), () => appDetailStaleMs(app()));

function Loading(props: { query: ReturnType<typeof environmentQuery> }) {
  return (
    <>
      <Show when={props.query.error()}>
        <div class="error-banner"><span class="msg">{props.query.error()}</span><button onClick={props.query.reload}>Retry</button></div>
      </Show>
      <Show when={!props.query.data() && props.query.loading()}><div class="nothing">Loading…</div></Show>
    </>
  );
}

function Differences(props: { conn: PaneProps["conn"]; env: EnvironmentInfo; other: SparkApplication; filter: string }) {
  const other = environmentQuery(props.conn, () => props.other);
  return (
    <>
      <Loading query={other} />
      <Show when={other.data()}>
        {(env) => (
          <Sections
            rows={(key) => differentRows(sectionRows(props.env, key), sectionRows(env(), key))}
            headers={["This application", applicationLabel(props.other)]}
            filter={props.filter}
            emptyText="The two applications have the same environment"
          />
        )}
      </Show>
    </>
  );
}

const applicationLabel = (app: SparkApplication) => `${app.name}, ${formatTime(latestAttempt(app)?.startTime)}`;

interface EnvironmentPaneProps extends PaneProps {
  /** The applications that the user can compare with this one. */
  applications?: SparkApplication[];
}

export default function EnvironmentPane(props: EnvironmentPaneProps) {
  const env = environmentQuery(props.conn, () => props.app);
  const [filter, setFilter] = createSignal("");
  const [otherId, setOtherId] = createSignal("");
  // The other runs of the same program are the usual choice.
  const choices = createMemo(() => {
    const others = (props.applications ?? []).filter((app) => app.id !== props.app.id);
    const isSameProgram = (app: SparkApplication) => app.name === props.app.name;
    return [...others.filter(isSameProgram), ...others.filter((app) => !isSameProgram(app))];
  });
  const other = createMemo(() => choices().find((app) => app.id === otherId()));

  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <div class="toolbar">
        <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
        <Show when={choices().length > 0}>
          <select aria-label="Compare with" onChange={(e) => setOtherId(e.currentTarget.value)}>
            <option value="">Compare with…</option>
            <For each={choices()}>{(app) => <option value={app.id} selected={app.id === otherId()}>{applicationLabel(app)}</option>}</For>
          </select>
        </Show>
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <Loading query={env} />
        <Show when={env.data()}>
          {(data) => (
            <Show
              when={other()?.id} keyed
              fallback={<Sections rows={(key) => sectionRows(data(), key)} filter={filter()} emptyText="The server has no environment for this application" />}
            >
              <Differences conn={props.conn} env={data()} other={other()!} filter={filter()} />
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}
