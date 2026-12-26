import { createSignal } from "solid-js";
import RequestDialog from "../../components/RequestDialog";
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
  const totalValid = () => {
    const number = Number(total());
    return Number.isInteger(number) && number > props.partitions && number <= MAX_PARTITIONS;
  };

  async function add() {
    const { conn, topic } = props;
    const partitions = Number(total());
    const params = { ...connExtras(conn), topic, partitions };
    try {
      await runTask(`Adding partitions to the topic ${topic}…`, () =>
        callSidecar("kafka.topic.addPartitions", params, conn.id));
      reportSuccess(`The topic ${topic} has ${partitions} partitions now`);
    } finally {
      // Kafka can add the partitions and give no answer, so the topic can change after an error too.
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topics"] });
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic", { topic }] });
    }
  }

  return (
    <RequestDialog label="Add partitions" title={`Add partitions to ${props.topic}`} action="Add partitions" activeAction="Adding…"
      canSend={totalValid()} send={add} hasChanges={() => !!total()} onClose={props.onClose}>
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
    </RequestDialog>
  );
}
