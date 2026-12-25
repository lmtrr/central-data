import { createMemo, For, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import { copyOrReport } from "../../clipboard";
import DetailHeader from "../../components/DetailHeader";
import { formatTime } from "../../format";
import { prettyJson } from "./json";
import type { KafkaMessage } from "./types";

function binaryLabel(text: string | null, binary: boolean): string {
  if (text === null) return "null";
  return binary ? `${text} (binary, hex)` : text;
}

// The Confluent format starts with a zero byte and the ID of a schema.
const mayHaveSchema = (hex: string | null) => hex?.startsWith("00 ") === true;

export default function MessageDetail(props: { message: KafkaMessage; hasRegistry: boolean }) {
  const fields = createMemo<[string, string][]>(() => [
    ["Time", formatTime(props.message.timestamp)],
    ["Key", binaryLabel(props.message.key, props.message.keyBinary)],
    ...(props.message.keySchema ? [["Key schema", props.message.keySchema] as [string, string]] : []),
    ...(props.message.valueSchema ? [["Value schema", props.message.valueSchema] as [string, string]] : []),
    ...props.message.headers.map((h): [string, string] => [`Header ${h.key}`, binaryLabel(h.value, h.binary)]),
  ]);
  const content = createMemo(() => {
    const { value, valueBinary } = props.message;
    if (value === null) return "No value (tombstone)";
    return (valueBinary ? null : prettyJson(value)) ?? value;
  });
  const binaryNote = () => {
    const { value, valueSchema } = props.message;
    const bytes = "The value is binary. These are its first bytes in hexadecimal.";
    if (valueSchema) return `${bytes} The app cannot decode it with its schema (${valueSchema}).`;
    if (props.hasRegistry || !mayHaveSchema(value)) return bytes;
    return `${bytes} If it is an Avro or Protobuf message, set the schema registry URL in the connection.`;
  };

  return (
    <div class="pane">
      <DetailHeader name={`Partition ${props.message.partition}, offset ${props.message.offset}`}>
        <Show when={props.message.value !== null && !props.message.valueBinary}>
          <button onClick={() => copyOrReport(props.message.value ?? "")}><Copy size={13} /> Copy value</button>
        </Show>
      </DetailHeader>
      <div class="kv-grid">
        <table>
          <tbody>
            <For each={fields()}>{([name, value]) => <tr><td class="k">{name}</td><td title={value}>{value}</td></tr>}</For>
          </tbody>
        </table>
      </div>
      <Show when={props.message.valueBinary}>
        <div class="console-note">{binaryNote()}</div>
      </Show>
      <Show when={props.message.truncated}>
        <div class="console-note">This message is too long. Only the start of it is shown.</div>
      </Show>
      <div class="console-text wrap"><div class="log-line">{content()}</div></div>
    </div>
  );
}
