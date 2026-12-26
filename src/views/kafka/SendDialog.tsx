import { createSignal, For, Show } from "solid-js";
import Modal from "../../components/Modal";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import KafkaPairRows, { type KafkaPair } from "./PairRows";
import { queryClient } from "../spark/query";

const AUTOMATIC_PARTITION = "";

interface Props {
  conn: Connection;
  topic: string;
  partitions: number[];
  /** The dialog starts with the content of this message. */
  copyOf?: { key: string | null; value: string | null; headers: { key: string; value: string | null }[] };
  onClose: () => void;
}

export default function KafkaSendDialog(props: Props) {
  const [partition, setPartition] = createSignal(AUTOMATIC_PARTITION);
  const [key, setKey] = createSignal(props.copyOf?.key ?? "");
  const [value, setValue] = createSignal(props.copyOf?.value ?? "");
  const [tombstone, setTombstone] = createSignal(props.copyOf?.value === null);
  const [headers, setHeaders] = createSignal<KafkaPair[]>(
    (props.copyOf?.headers ?? []).map((h) => ({ key: h.key, value: h.value ?? "" })));
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const content = () => JSON.stringify([partition(), key(), value(), tombstone(), headers()]);
  const firstContent = content();

  // A closed dialog cannot show the error of a message that is on its way.
  const close = () => { if (!sending()) props.onClose(); };

  async function send() {
    const { conn, topic } = props;
    const params = {
      ...connExtras(conn),
      topic,
      ...(partition() === AUTOMATIC_PARTITION ? {} : { partition: Number(partition()) }),
      ...(key() ? { key: key() } : {}),
      value: tombstone() ? null : value(),
      headers: headers(),
    };
    setSending(true);
    setError(null);
    try {
      const stored = await runTask(`Sending a message to ${topic}…`, () =>
        callSidecar<{ partition: number; offset: number }>("kafka.produce", params, conn.id));
      reportSuccess(`Sent a message to partition ${stored.partition} at offset ${stored.offset}`);
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
      // Kafka can store a message and give no answer, so the offsets can change after an error too.
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic"] });
    }
  }

  return (
    <Modal class="conn-form" label="Send message" onClose={close} busy={sending()}
      hasChanges={() => content() !== firstContent}>
      <div class="modal-title">Send a message to {props.topic}</div>
      <div class="modal-body">
        <label class="cf-row">
          <span class="cf-label">Partition</span>
          <span class="cf-field">
            <select value={partition()} onChange={(e) => setPartition(e.currentTarget.value)}>
              <option value={AUTOMATIC_PARTITION}>Automatic</option>
              <For each={props.partitions}>{(p) => <option value={String(p)}>Partition {p}</option>}</For>
            </select>
          </span>
        </label>
        <label class="cf-row">
          <span class="cf-label">Key</span>
          <span class="cf-field">
            <input autofocus value={key()} placeholder="Empty for no key" onInput={(e) => setKey(e.currentTarget.value)} />
          </span>
        </label>
        <label class="cf-row">
          <span class="cf-label">Value</span>
          <span class="cf-field">
            <textarea rows={8} spellcheck={false} disabled={tombstone()} value={value()}
              onInput={(e) => setValue(e.currentTarget.value)} />
          </span>
        </label>
        <div class="cf-row">
          <span class="cf-label" />
          <span class="cf-field">
            <label class="cf-check">
              <input type="checkbox" checked={tombstone()} onChange={(e) => setTombstone(e.currentTarget.checked)} />
              No value (tombstone)
            </label>
            <Show when={props.conn.kafka?.schemaRegistryUrl}>
              <span class="cf-hint cf-hint-wrap">
                The app sends the message as text. It does not encode the message with a schema of the registry.
              </span>
            </Show>
          </span>
        </div>
        <KafkaPairRows label="Headers" item="Header" keyLabel="Header key" keyPlaceholder="Key"
          pairs={headers()} onChange={setHeaders} />
        <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={sending()} onClick={close}>Cancel</button>
        <button class="primary" disabled={sending()} onClick={() => void send()}>{sending() ? "Sending…" : "Send"}</button>
      </div>
    </Modal>
  );
}
