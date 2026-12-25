import { createMemo, lazy, Show } from "solid-js";
import TypeIcon from "../components/TypeIcon";
import ViewBoundary from "../components/ViewBoundary";
import { upsertConnection } from "../connections/changes";
import type { Connection } from "../connections/types";
import { state, type OpenTab } from "../store";
import { isObjectStore } from "../views/objectStores";
import { tabConnection } from "./tabInfo";

const ZeppelinView = lazy(() => import("../views/zeppelin/ZeppelinView"));
const ZeppelinNotesView = lazy(() => import("../views/zeppelin/ZeppelinNotesView"));
const SparkConnectionView = lazy(() => import("../views/spark/SparkConnectionView"));
const FlinkView = lazy(() => import("../views/FlinkView"));
const SparkMasterView = lazy(() => import("../views/SparkMasterView"));
const YarnView = lazy(() => import("../views/YarnView"));
const FileSystemView = lazy(() => import("../views/FileSystemView"));
const HiveView = lazy(() => import("../views/HiveView"));
const EmrView = lazy(() => import("../views/EmrView"));
const KafkaView = lazy(() => import("../views/KafkaView"));
const ObjectStoreView = lazy(() => import("../views/ObjectStoreView"));
const FileView = lazy(() => import("../views/FileView"));
const SettingsView = lazy(() => import("../views/SettingsView"));

function DisabledConnection(props: { conn: Connection }) {
  return (
    <div class="disabled-conn">
      <TypeIcon type={props.conn.type} />
      <p>"{props.conn.name}" is disabled.</p>
      <button class="primary" onClick={() => upsertConnection({ ...props.conn, enabled: true })}>Enable</button>
    </div>
  );
}

export default function EditorPane(props: { tab: OpenTab }) {
  // Restored tabs must not read files or contact servers before the first visit.
  const visited = createMemo<boolean>(previous => previous || state.activeTab === props.tab.key, false);
  const exists = () => !!tabConnection(props.tab);
  // Running work and cleanups of a view still read the connection after its removal, so the last value stays.
  const lastConn = createMemo<Connection | undefined>(previous => tabConnection(props.tab) ?? previous);
  const conn = () => lastConn()!;
  return (
    <div class={`editor-pane ${state.activeTab === props.tab.key ? "active" : ""}`}>
      <ViewBoundary name={props.tab.title}>
      <Show when={props.tab.kind === "connection" && visited() && exists()}>
        <Show when={conn().enabled !== false} fallback={<DisabledConnection conn={conn()} />}>
        <>
          <Show when={conn().type === "spark-history"}>
            <SparkConnectionView conn={conn()} tabKey={props.tab.key} active={state.activeTab === props.tab.key} />
          </Show>
          <Show when={conn().type === "flink"}><FlinkView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "spark-master"}><SparkMasterView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "yarn"}><YarnView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "hdfs"}><FileSystemView conn={conn()} service="hdfs" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "sftp"}><FileSystemView conn={conn()} service="sftp" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "local"}><FileSystemView conn={conn()} service="local" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "hive" || conn().type === "glue"}><HiveView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "emr"}><EmrView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "kafka"}><KafkaView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={isObjectStore(conn().type)}><ObjectStoreView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "zeppelin"}>
            <ZeppelinNotesView conn={conn()} tabKey={props.tab.key} />
          </Show>
        </>
        </Show>
      </Show>
      <Show when={props.tab.kind === "file" && visited()}>
        <FileView tabKey={props.tab.key} filePath={props.tab.filePath ?? ""} />
      </Show>
      <Show when={props.tab.kind === "settings"}>
        <SettingsView />
      </Show>
      <Show when={props.tab.kind === "note" && visited() && exists()}>
        <Show when={conn().enabled !== false} fallback={<DisabledConnection conn={conn()} />}>
          <ZeppelinView
            conn={conn()}
            noteId={props.tab.noteId ?? ""}
            tabKey={props.tab.key}
            active={state.activeTab === props.tab.key}
          />
        </Show>
      </Show>
      </ViewBoundary>
    </div>
  );
}
