import { createSignal, Show } from "solid-js";
import Modal from "../../components/Modal";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { reportSuccess, runTask } from "../../status";
import { settingMeaning } from "./settingMeaning";
import { queryClient } from "../spark/query";

// The sidecar sends this text in place of a sensitive value.
const HIDDEN_VALUE = "[hidden]";

export interface KafkaConfig {
  name: string;
  value: string | null;
  /** False for a value that the topic gets from the broker. */
  ofTopic: boolean;
}

interface Props {
  conn: Connection;
  topic: string;
  /** The setting to edit. Without it, the dialog adds a setting. */
  setting?: KafkaConfig;
  onClose: () => void;
}

export default function KafkaSettingDialog(props: Props) {
  const isHidden = () => props.setting?.value === HIDDEN_VALUE;
  const oldName = () => props.setting?.name ?? "";
  const oldValue = () => (isHidden() ? "" : props.setting?.value ?? "");
  const [name, setName] = createSignal(oldName());
  const [value, setValue] = createSignal(oldValue());
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const canSave = () => !saving() && !!name().trim() && !(isHidden() && !value());

  // A closed dialog cannot show the error of a request that is on its way.
  const close = () => { if (!saving()) props.onClose(); };

  const isChanged = () => name() !== oldName() || value() !== oldValue();
  let valueField: HTMLInputElement | undefined;

  /** An empty value can turn off a protection of the topic, so only a click on Save sends it. */
  function onEnter() {
    if (props.setting && !isChanged()) { close(); return; }
    if (!value()) { valueField?.focus(); return; }
    if (canSave()) void save();
  }

  async function save() {
    const { conn, topic } = props;
    const setting = name().trim();
    const params = { ...connExtras(conn), topic, name: setting, value: value() };
    setSaving(true);
    setError(null);
    try {
      await runTask(`Saving the setting ${setting}…`, () => callSidecar("kafka.topic.setConfig", params, conn.id));
      reportSuccess(`Saved the setting ${setting} of the topic ${topic}`);
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
      // Kafka can save the setting and give no answer, so the config can change after an error too.
      void queryClient.invalidateQueries({ queryKey: [conn.id, "kafka.topic", { topic }] });
    }
  }

  return (
    <Modal class="conn-form" label={props.setting ? "Edit setting" : "Add setting"} onClose={close} busy={saving()}
      onEnter={onEnter}
      hasChanges={isChanged}>
      <div class="modal-title">{props.setting ? "Edit a setting of" : "Add a setting to"} {props.topic}</div>
      <div class="modal-body">
        <label class="cf-row">
          <span class="cf-label">Name</span>
          <span class="cf-field">
            <input autofocus={!props.setting} readOnly={!!props.setting} spellcheck={false} placeholder="retention.ms"
              value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          </span>
        </label>
        <label class="cf-row">
          <span class="cf-label">Value</span>
          <span class="cf-field">
            <input ref={valueField} aria-label="Value" autofocus={!!props.setting} spellcheck={false} value={value()} onInput={(e) => setValue(e.currentTarget.value)} />
            <Show when={settingMeaning(name().trim(), value())}>
              {(meaning) => <span class="cf-hint">= {meaning()}</span>}
            </Show>
          </span>
        </label>
        <Show when={isHidden()}>
          <p class="dialog-message">Kafka does not show the present value of this setting. Enter the new value.</p>
        </Show>
        <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={saving()} onClick={close}>Cancel</button>
        <button class="primary" disabled={!canSave()} onClick={() => void save()}>
          {saving() ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}
