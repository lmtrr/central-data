import { createSignal, For, Index, Show } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import Modal from "../components/Modal";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { callSidecar } from "../sidecar";
import { reportSuccess, runTask } from "../status";
import { queryClient } from "./spark/query";

const AUTOMATIC_PARTITION = "";

interface MessageHeader { key: string; value: string }

interface Props {
  conn: Connection;
  topic: string;
  partitions: number[];
  onClose: () => void;
}

export default function KafkaSendDialog(props: Props) {
  const [partition, setPartition] = createSignal(AUTOMATIC_PARTITION);
  const [key, setKey] = createSignal("");
  const [value, setValue] = createSignal("");
  const [tombstone, setTombstone] = createSignal(false);
  const [headers, setHeaders] = createSignal<MessageHeader[]>([]);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const changeHeader = (index: number, change: Partial<MessageHeader>) =>
    setHeaders((list) => list.map((header, i) => (i === index ? { ...header, ...change } : header)));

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
    <Modal class="conn-form" label="Send message" onClose={close}>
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
            <input value={key()} placeholder="Empty for no key" onInput={(e) => setKey(e.currentTarget.value)} />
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
        <div class="cf-row">
          <span class="cf-label">Headers</span>
          <div class="cf-field">
            <Index each={headers()}>
              {(header, i) => (
                <div class="cf-inline">
                  <input aria-label="Header key" placeholder="Key" value={header().key}
                    onInput={(e) => changeHeader(i, { key: e.currentTarget.value })} />
                  <input aria-label="Header value" placeholder="Value" value={header().value}
                    onInput={(e) => changeHeader(i, { value: e.currentTarget.value })} />
                  <button class="icon-btn" title="Remove header"
                    onClick={() => setHeaders((list) => list.filter((_, index) => index !== i))}><X /></button>
                </div>
              )}
            </Index>
            <div>
              <button onClick={() => setHeaders((list) => [...list, { key: "", value: "" }])}><Plus size={13} /> Add header</button>
            </div>
          </div>
        </div>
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
