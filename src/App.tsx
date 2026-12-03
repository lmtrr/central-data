import { createSignal, Match, onMount, Switch } from "solid-js";
import QueryView from "./components/QueryView";
import FilesView from "./views/FilesView";
import CloudView from "./views/CloudView";
import { callSidecar } from "./sidecar";

type ViewKey = "files" | "spark" | "yarn" | "hive" | "kafka" | "s3" | "cloud";

const NAV: { key: ViewKey; label: string }[] = [
  { key: "files", label: "Files" },
  { key: "spark", label: "Spark" },
  { key: "yarn", label: "YARN" },
  { key: "hive", label: "Hive Metastore" },
  { key: "kafka", label: "Kafka" },
  { key: "s3", label: "S3" },
  { key: "cloud", label: "Cloud" },
];

interface PingResult {
  version: string;
  javaVersion: string;
}

function HiveView() {
  const [mode, setMode] = createSignal<"hive.databases" | "hive.tables">("hive.databases");
  return (
    <QueryView
      title="Hive Metastore"
      method={mode()}
      fields={[
        { key: "uri", label: "Metastore URI", placeholder: "thrift://localhost:9083" },
        ...(mode() === "hive.tables"
          ? [{ key: "database", label: "Database", placeholder: "default" }]
          : []),
      ]}
    >
      <label>
        Action
        <select value={mode()} onChange={(e) => setMode(e.currentTarget.value as "hive.databases" | "hive.tables")}>
          <option value="hive.databases">List databases</option>
          <option value="hive.tables">List tables</option>
        </select>
      </label>
    </QueryView>
  );
}

export default function App() {
  const [view, setView] = createSignal<ViewKey>("files");
  const [status, setStatus] = createSignal("connecting…");

  onMount(() => {
    callSidecar<PingResult>("system.ping", {})
      .then((p) => setStatus(`sidecar ${p.version} · java ${p.javaVersion}`))
      .catch((e) => setStatus(`sidecar error: ${String(e)}`));
  });

  return (
    <>
      <div class="layout">
        <nav class="sidebar">
          <h1>Central Data</h1>
          {NAV.map((item) => (
            <button
              class={view() === item.key ? "active" : ""}
              onClick={() => setView(item.key)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <main class="content">
          <Switch>
            <Match when={view() === "files"}><FilesView /></Match>
            <Match when={view() === "spark"}>
              <QueryView
                title="Spark"
                method="spark.applications"
                fields={[{ key: "baseUrl", label: "History Server URL", placeholder: "http://localhost:18080" }]}
              />
            </Match>
            <Match when={view() === "yarn"}>
              <QueryView
                title="YARN"
                method="yarn.applications"
                fields={[{ key: "baseUrl", label: "ResourceManager URL", placeholder: "http://localhost:8088" }]}
              />
            </Match>
            <Match when={view() === "hive"}><HiveView /></Match>
            <Match when={view() === "kafka"}>
              <QueryView
                title="Kafka"
                method="kafka.topics"
                fields={[{ key: "bootstrapServers", label: "Bootstrap servers", placeholder: "localhost:9092" }]}
              />
            </Match>
            <Match when={view() === "s3"}>
              <QueryView
                title="S3"
                method="s3.list"
                fields={[
                  { key: "bucket", label: "Bucket" },
                  { key: "prefix", label: "Prefix" },
                  { key: "region", label: "Region", placeholder: "us-east-1" },
                  { key: "endpoint", label: "Endpoint (optional)", placeholder: "http://localhost:9000" },
                ]}
              />
            </Match>
            <Match when={view() === "cloud"}><CloudView /></Match>
          </Switch>
        </main>
      </div>
      <footer class="statusbar">{status()}</footer>
    </>
  );
}
