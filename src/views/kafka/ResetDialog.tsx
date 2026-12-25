import { createSignal, For, Show } from "solid-js";
import Modal from "../../components/Modal";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { parseDateTimeInput, showsUtc } from "../../format";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import { queryClient } from "../spark/query";

const POSITIONS = [
  { value: "earliest", label: "Earliest" },
  { value: "latest", label: "Latest" },
  { value: "time", label: "From time" },
] as const;
const PARTITION_POSITIONS = [{ value: "offset", label: "Offset" }, ...POSITIONS] as const;
type Position = (typeof PARTITION_POSITIONS)[number]["value"];

export interface GroupPlace { topic: string; partition: number; committed: number | null }

const WHOLE_NUMBER = /^\d+$/;

interface Props {
  conn: Connection;
  groupId: string;
  topics: string[];
  /** The only partition to change. Without it, the dialog changes all partitions of a topic. */
  place?: GroupPlace;
  onClose: () => void;
}

export default function KafkaResetDialog(props: Props) {
  const [chosenTopic, setChosenTopic] = createSignal<string | null>(null);
  const topic = () => props.place?.topic ?? chosenTopic() ?? props.topics[0];
  const [to, setTo] = createSignal<Position>(props.place ? "offset" : "earliest");
  const [offset, setOffset] = createSignal(String(props.place?.committed ?? ""));
  const [time, setTime] = createSignal("");
  const [resetting, setResetting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const positionValid = () => {
    if (to() === "offset") return WHOLE_NUMBER.test(offset());
    return to() !== "time" || parseDateTimeInput(time()) !== null;
  };

  // A closed dialog cannot show the error of a reset that is on its way.
  const close = () => { if (!resetting()) props.onClose(); };

  async function reset() {
    const { conn, groupId, place } = props;
    const params = {
      ...connExtras(conn),
      groupId,
      topic: topic(),
      ...(place ? { partition: place.partition } : {}),
      to: to(),
      ...(to() === "offset" ? { offset: Number(offset()) } : {}),
      ...(to() === "time" ? { time: parseDateTimeInput(time()) } : {}),
    };
    setResetting(true);
    setError(null);
    try {
      await runTask(`Resetting the offsets of ${groupId}…`, () =>
        callSidecar("kafka.group.resetOffsets", params, conn.id));
      reportSuccess(`Reset the offsets of the group ${groupId} for ${place ? `partition ${place.partition} of ` : ""}the topic ${params.topic}`);
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setResetting(false);
      // Kafka can refuse one partition and change the others, so the offsets can change after an error too.
      for (const method of ["kafka.group", "kafka.groups"]) {
        void queryClient.invalidateQueries({ queryKey: [conn.id, method] });
      }
    }
  }

  return (
    <Modal class="conn-form" label="Reset offsets" onClose={close}>
      <div class="modal-title">Reset the offsets of {props.groupId}</div>
      <div class="modal-body">
        <p class="dialog-message">
          {props.place
            ? `This changes only the offset of partition ${props.place.partition} of the topic ${props.place.topic}.`
            : "This changes the offsets of all partitions of the topic."} The group will read messages again, or skip messages.
          You cannot undo this.
        </p>
        <Show when={!props.place}>
          <label class="cf-row">
            <span class="cf-label">Topic</span>
            <span class="cf-field">
              <select value={topic()} onChange={(e) => setChosenTopic(e.currentTarget.value)}>
                <For each={props.topics}>{(name) => <option value={name}>{name}</option>}</For>
              </select>
            </span>
          </label>
        </Show>
        <label class="cf-row">
          <span class="cf-label">Position</span>
          <span class="cf-field">
            <select value={to()} onChange={(e) => setTo(e.currentTarget.value as Position)}>
              <For each={props.place ? PARTITION_POSITIONS : POSITIONS}>{(p) => <option value={p.value}>{p.label}</option>}</For>
            </select>
          </span>
        </label>
        <Show when={to() === "offset"}>
          <label class="cf-row">
            <span class="cf-label">Offset</span>
            <span class="cf-field">
              <input aria-label="Offset" type="number" min="0" value={offset()} onInput={(e) => setOffset(e.currentTarget.value)} />
              <Show when={props.place?.committed != null}>
                <span class="cf-hint cf-hint-wrap">
                  The group reads offset {props.place!.committed} next. To skip that message, enter {props.place!.committed! + 1}.
                </span>
              </Show>
            </span>
          </label>
        </Show>
        <Show when={to() === "time"}>
          <label class="cf-row">
            <span class="cf-label">Start time</span>
            <span class="cf-field">
              <input type="datetime-local" step="1" value={time()} onInput={(e) => setTime(e.currentTarget.value)} />
              <Show when={showsUtc()}><span class="cf-hint">UTC</span></Show>
              <span class="cf-hint cf-hint-wrap">A partition without a message at or after this time goes to its end.</span>
            </span>
          </label>
        </Show>
        <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={resetting()} onClick={close}>Cancel</button>
        <button class="danger" disabled={resetting() || !positionValid()} onClick={() => void reset()}>
          {resetting() ? "Resetting…" : "Reset"}
        </button>
      </div>
    </Modal>
  );
}
