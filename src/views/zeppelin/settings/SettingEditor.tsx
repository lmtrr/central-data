import { For, Show } from "solid-js";
import { statusLabel } from "../../../format";
import type { ZeppelinInterpreterSetting } from "../../../zeppelin/types";
import DependencyTable from "./DependencyTable";
import { MAX_PORT, MIN_PORT } from "./faults";
import { CommaListInput } from "./fields";
import PropertyTable from "./PropertyTable";

const INSTANTIATIONS = ["shared", "scoped", "isolated"];
const NO_PORT = -1;
const STATUS_CLASSES: Record<string, string> = { ERROR: "error", DOWNLOADING: "warn" };

const portText = (port: number | undefined) => (port && port > 0 ? String(port) : "");

interface Props {
  setting: ZeppelinInterpreterSetting;
  /** A new setting is not on the server. */
  isNew: boolean;
  onPatch: (patch: Partial<ZeppelinInterpreterSetting>) => void;
}

export default function SettingEditor(props: Props) {
  const s = () => props.setting;
  const patchOption = (patch: Record<string, unknown>) => props.onPatch({ option: { ...s().option, ...patch } });
  return (
    <>
      <div class="zs-row">
        <label class="zs-field"><span>Name</span>
          <input value={s().name} disabled={!props.isNew}
            title={props.isNew ? undefined : "Zeppelin cannot change the name of a saved setting"}
            onInput={(e) => props.onPatch({ name: e.currentTarget.value })} />
        </label>
        <span class={`zs-chip ${STATUS_CLASSES[s().status ?? ""] ?? "ready"}`}>
          {statusLabel(s().status ?? "READY")}
        </span>
      </div>
      <div class="zs-row zs-tagrow">
        <For each={s().interpreterGroup ?? []}>
          {(i) => <span class="zs-tag">%{i.name}</span>}
        </For>
      </div>
      <Show when={s().status === "ERROR"}><div class="zs-row"><div class="zs-errors">{s().errorReason}</div></div></Show>
      <div class="zs-row">
        <span class="zs-label">Instantiation</span>
        per note
        <select aria-label="Instantiation per note" value={s().option?.perNote ?? "shared"}
          onChange={(e) => patchOption({ perNote: e.currentTarget.value })}>
          <For each={INSTANTIATIONS}>{(o) => <option value={o}>{o}</option>}</For>
        </select>
        per user
        <select aria-label="Instantiation per user" value={s().option?.perUser ?? "shared"}
          onChange={(e) => patchOption({ perUser: e.currentTarget.value })}>
          <For each={INSTANTIATIONS}>{(o) => <option value={o}>{o}</option>}</For>
        </select>
      </div>
      <div class="zs-row">
        <label class="zs-check">
          <input type="checkbox" checked={s().option?.setPermission ?? false}
            onChange={(e) => patchOption({ setPermission: e.currentTarget.checked })} />
          Set permission
        </label>
        <CommaListInput label="Owners" placeholder="Owners, separated by commas"
          disabled={!(s().option?.setPermission ?? false)}
          values={s().option?.owners ?? []}
          onChange={(owners) => patchOption({ owners })} />
      </div>
      <div class="zs-row">
        <label class="zs-check">
          <input type="checkbox" checked={s().option?.isExistingProcess ?? false}
            onChange={(e) => patchOption({ isExistingProcess: e.currentTarget.checked })} />
          Connect to an existing process
        </label>
        <input aria-label="Host" placeholder="Host" disabled={!(s().option?.isExistingProcess ?? false)}
          value={s().option?.host ?? ""} onInput={(e) => patchOption({ host: e.currentTarget.value })} />
        <input aria-label="Port" placeholder="Port" type="number" min={MIN_PORT} max={MAX_PORT} disabled={!(s().option?.isExistingProcess ?? false)}
          value={portText(s().option?.port)}
          onInput={(e) => patchOption({ port: Number(e.currentTarget.value) || NO_PORT })} />
      </div>
      <PropertyTable properties={s().properties ?? {}} onChange={(properties) => props.onPatch({ properties })} />
      <DependencyTable dependencies={s().dependencies ?? []} onChange={(dependencies) => props.onPatch({ dependencies })} />
    </>
  );
}
