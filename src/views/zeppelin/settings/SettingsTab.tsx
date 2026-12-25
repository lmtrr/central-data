import { Show } from "solid-js";
import Power from "lucide-solid/icons/power";
import { confirmDialog } from "../../../dialogs";
import ItemList from "./ItemList";
import SettingEditor from "./SettingEditor";
import type { SettingsState } from "./settingsState";

interface Props {
  state: SettingsState;
  onRefresh: () => void;
  onAdd: () => void;
  restart: (settingId: string) => void;
  /** The last item is gone, so its button cannot keep the focus. */
  onEmpty: () => void;
}

export default function SettingsTab(props: Props) {
  const { current, isUnsaved, draftSettings, removeSetting } = props.state;

  async function remove() {
    const setting = current();
    if (!setting || !await confirmDialog({
      title: `Remove interpreter setting "${setting.name}"?`,
      message: "Its running cells stop when you save the changes.",
      confirmLabel: "Remove", danger: true,
    })) return;
    removeSetting(setting.id);
    if (!current()) props.onEmpty();
  }

  const RestartButton = () => (
    <button class="icon-btn" title={isUnsaved() ? "Save the setting before a restart" : "Restart"}
      disabled={!current() || isUnsaved()} onClick={() => props.restart(current()!.id)}><Power size={13} /></button>
  );

  return (
    <div class="zs-split">
      <ItemList items={draftSettings()} nameOf={(s) => s.name} noun="settings"
        detailOf={(s) => (s.group === s.name ? undefined : s.group)}
        selectedId={props.state.selectedId()} onSelect={props.state.select} isSaving={props.state.isSaving()}
        onRefresh={props.onRefresh} onAdd={props.onAdd} onRemove={() => void remove()} actions={<RestartButton />} />
      <div class="zs-right">
        <Show when={current()} fallback={<Show when={draftSettings().length > 0}><div class="zs-empty">Select a setting</div></Show>}>
          {(setting) => <SettingEditor setting={setting()} isNew={isUnsaved()} onPatch={props.state.patchSetting} />}
        </Show>
      </div>
    </div>
  );
}
