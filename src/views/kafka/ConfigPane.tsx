import { createSignal, Show } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { confirmDialog } from "../../dialogs";
import { callSidecar } from "../../sidecar";
import { reportError, reportSuccess, runTask } from "../../status";
import { type Query, queryClient } from "../spark/query";
import KafkaSettingDialog, { type KafkaConfig } from "./SettingDialog";
import { settingMeaning } from "./settingMeaning";
import type { KafkaTopicDetail } from "./types";

const CONFIG_COLUMNS: Col<KafkaConfig>[] = [
  { id: "name", header: "Name", accessor: (c) => c.name, width: 220 },
  { id: "value", header: "Value", accessor: (c) => c.value, width: 200, flexible: true },
  { id: "meaning", header: "Meaning", accessor: (c) => settingMeaning(c.name, c.value) ?? "", width: 100 },
  { id: "origin", header: "Set by", accessor: (c) => (c.ofTopic ? "Topic" : "Broker"), width: 90 },
];

interface ConfigPaneProps {
  conn: () => Connection;
  topic: string;
  internal: boolean;
  detail: Query<KafkaTopicDetail>;
}

export default function ConfigPane(props: ConfigPaneProps) {
  const [addOpen, setAddOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<KafkaConfig | null>(null);
  const configError = () => props.detail.data()?.configError;

  async function resetSetting(name: string) {
    const { topic } = props;
    const conn = props.conn();
    const params = { ...connExtras(conn), topic, name };
    const confirmed = await confirmDialog({
      title: `Reset the setting "${name}"?`,
      message: `The topic ${topic} then uses the default value of the broker.`,
      confirmLabel: "Reset setting",
    });
    if (!confirmed) return;
    try {
      await runTask(`Resetting the setting ${name}…`, () => callSidecar("kafka.topic.setConfig", params, conn.id));
      reportSuccess(`Reset the setting ${name} of the topic ${topic}`);
    } catch (e) {
      reportError(e);
    }
    void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic", { topic }] });
  }

  return (
    <>
      <Show when={!props.internal}>
        <div class="toolbar"><button onClick={() => setAddOpen(true)}>Add setting…</button></div>
      </Show>
      <Show when={addOpen()}>
        <KafkaSettingDialog conn={props.conn()} topic={props.topic} onClose={() => setAddOpen(false)} />
      </Show>
      <Show when={editing()} keyed>
        {(setting) => <KafkaSettingDialog conn={props.conn()} topic={props.topic} setting={setting} onClose={() => setEditing(null)} />}
      </Show>
      <DataTable
        tableKey={`kafka-config:${props.conn().id}`}
        data={props.detail.data()?.configs ?? []}
        columns={CONFIG_COLUMNS}
        rowKey={(c) => c.name}
        loading={props.detail.loading()}
        error={props.detail.error() ?? (configError() ? `Cannot read the config: ${configError()}` : null)}
        onRetry={props.detail.reload}
        emptyText="All settings have their default values"
        onOpen={props.internal ? undefined : setEditing}
        rowMenu={(c) => props.internal ? [] : [
          { label: "Edit…", onClick: () => setEditing(c) },
          ...(c.ofTopic ? [{ label: "Reset to Default…", onClick: () => void resetSetting(c.name) }] : []),
        ]}
      />
    </>
  );
}
