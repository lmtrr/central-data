import { createSignal, Show } from "solid-js";
import Modal from "../../components/Modal";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import { MAX_PARTITIONS } from "./TopicDialog";
import { queryClient } from "../spark/query";

interface Props {
  conn: Connection;
  topic: string;
  /** The present number of partitions. */
  partitions: number;
  onClose: () => void;
}

export default function KafkaPartitionsDialog(props: Props) {
  const [total, setTotal] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const totalValid = () => {
    const number = Number(total());
    return Number.isInteger(number) && number > props.partitions && number <= MAX_PARTITIONS;
  };

  // A closed dialog cannot show the error of a request that is on its way.
  const close = () => { if (!adding()) props.onClose(); };

  async function add() {
    const { conn, topic } = props;
    const partitions = Number(total());
    const params = { ...connExtras(conn), topic, partitions };
    setAdding(true);
    setError(null);
    try {
      await runTask(`Adding partitions to the topic ${topic}…`, () =>
        callSidecar("kafka.topic.addPartitions", params, conn.id));
      reportSuccess(`The topic ${topic} has ${partitions} partitions now`);
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setAdding(false);
      // Kafka can add the partitions and give no answer, so the topic can change after an error too.
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topics"] });
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic", { topic }] });
    }
  }

  return (
    <Modal class="conn-form" label="Add partitions" onClose={close} busy={adding()} hasChanges={() => !!total()}>
      <div class="modal-title">Add partitions to {props.topic}</div>
      <div class="modal-body">
        <p class="dialog-message">
          After this change, messages with the same key can go to a different partition than before.
          You cannot undo this, because Kafka cannot remove partitions.
        </p>
        <label class="cf-row">
          <span class="cf-label">New total</span>
          <span class="cf-field">
            <input autofocus type="number" min={props.partitions + 1} max={MAX_PARTITIONS}
              placeholder={`More than ${props.partitions}`} value={total()} onInput={(e) => setTotal(e.currentTarget.value)} />
          </span>
        </label>
        <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={adding()} onClick={close}>Cancel</button>
        <button class="primary" disabled={adding() || !totalValid()} onClick={() => void add()}>
          {adding() ? "Adding…" : "Add partitions"}
        </button>
      </div>
    </Modal>
  );
}
