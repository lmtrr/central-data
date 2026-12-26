import { createSignal, Show } from "solid-js";
import Modal from "../../components/Modal";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import KafkaPairRows, { type KafkaPair } from "./PairRows";
import { queryClient } from "../spark/query";

export const MAX_PARTITIONS = 10_000;
const MAX_REPLICATION = 32_767;

interface Props {
  conn: Connection;
  onCreated: (topic: string) => void;
  onClose: () => void;
}

export default function KafkaTopicDialog(props: Props) {
  const [name, setName] = createSignal("");
  const [partitions, setPartitions] = createSignal("");
  const [replication, setReplication] = createSignal("");
  const [settings, setSettings] = createSignal<KafkaPair[]>([]);
  const [creating, setCreating] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const canCreate = () => !creating() && !!name().trim();

  // A closed dialog cannot show the error of a request that is on its way.
  const close = () => { if (!creating()) props.onClose(); };

  let body: HTMLDivElement | undefined;

  function onEnter() {
    const empty = [...body?.querySelectorAll<HTMLInputElement>(".cf-inline input") ?? []].find((field) => !field.value.trim());
    if (empty) { empty.focus(); return; }
    if (canCreate()) void create();
  }

  async function create() {
    const { conn } = props;
    const topic = name().trim();
    const names = settings().map((s) => s.key.trim());
    const double = names.find((key, i) => names.indexOf(key) !== i);
    if (double) { setError(`The setting ${double} is in the list two times.`); return; }
    const params = {
      ...connExtras(conn),
      topic,
      ...(partitions() ? { partitions: Number(partitions()) } : {}),
      ...(replication() ? { replication: Number(replication()) } : {}),
      configs: Object.fromEntries(settings().map((s) => [s.key.trim(), s.value])),
    };
    setCreating(true);
    setError(null);
    try {
      await runTask(`Creating the topic ${topic}…`, () => callSidecar("kafka.topic.create", params, conn.id));
      reportSuccess(`Created the topic ${topic}`);
      props.onCreated(topic);
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
      // Kafka can create a topic and give no answer, so the list can change after an error too.
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topics"] });
    }
  }

  return (
    <Modal class="conn-form" label="New topic" onClose={close} busy={creating()} onEnter={onEnter}
      hasChanges={() => [name(), partitions(), replication()].some(Boolean) || settings().length > 0}>
      <div class="modal-title">Create a topic</div>
      <div ref={body} class="modal-body">
        <label class="cf-row">
          <span class="cf-label">Name</span>
          <span class="cf-field">
            <input autofocus spellcheck={false} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          </span>
        </label>
        <label class="cf-row">
          <span class="cf-label">Partitions</span>
          <span class="cf-field">
            <input type="number" min="1" max={MAX_PARTITIONS} placeholder="Broker default" value={partitions()}
              onInput={(e) => setPartitions(e.currentTarget.value)} />
          </span>
        </label>
        <label class="cf-row">
          <span class="cf-label">Replication</span>
          <span class="cf-field">
            <input type="number" min="1" max={MAX_REPLICATION} placeholder="Broker default" value={replication()}
              onInput={(e) => setReplication(e.currentTarget.value)} />
          </span>
        </label>
        <KafkaPairRows label="Settings" item="Setting" keyLabel="Setting name" keyPlaceholder="retention.ms"
          pairs={settings()} onChange={setSettings} />
        <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={creating()} onClick={close}>Cancel</button>
        <button class="primary" disabled={!canCreate()} onClick={() => void create()}>
          {creating() ? "Creating…" : "Create"}
        </button>
      </div>
    </Modal>
  );
}
