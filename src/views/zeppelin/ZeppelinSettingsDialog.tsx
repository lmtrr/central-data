import { createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import Modal from "../../components/Modal";
import Tabs from "../../components/Tabs";
import TypeIcon from "../../components/TypeIcon";
import type { Connection } from "../../connections/types";
import { confirmDialog, confirmDiscard } from "../../dialogs";
import { reportError } from "../../status";
import { groupsFromSettings, type InterpreterGroup } from "../../zeppelin/interpreters";
import { restartInterpreter } from "../../zeppelin/restart";
import { bindingRows, type PlanOp } from "../../zeppelin/settings";
import type { ZeppelinNote } from "../../zeppelin/types";
import AddSettingForm from "./settings/AddSettingForm";
import BindingsTab from "./settings/BindingsTab";
import DependenciesTab from "./settings/DependenciesTab";
import { usedNameError } from "./settings/names";
import RepositoriesTab from "./settings/RepositoriesTab";
import { createSettingsState } from "./settings/settingsState";
import SettingsTab from "./settings/SettingsTab";

interface Props {
  conn: Connection;
  note: ZeppelinNote | null;
  noteId: string;
  /** The live connection gives these to each user. Only an administrator can load the settings. */
  groups: InterpreterGroup[] | null;
  onClose: () => void;
}

const TABS = ["Interpreter bindings", "Dependencies", "Interpreter settings", "Repository settings"] as const;
type Tab = (typeof TABS)[number];

// The server restarts an interpreter after each change of its settings.
function confirmRestart(ops: PlanOp[]): Promise<boolean> {
  const names = ops.flatMap((op) => (op.kind === "setting.update" ? [`"${op.setting.name}"`] : []));
  if (!names.length) return Promise.resolve(true);
  return confirmDialog({
    title: `Restart the interpreter${names.length === 1 ? "" : "s"} ${names.join(", ")}?`,
    message: "Zeppelin restarts an interpreter after a change of its settings. "
      + "Its running cells stop, and the notes that use it lose their variables.",
    confirmLabel: "Save and restart", danger: true,
  });
}

export default function ZeppelinSettingsDialog(props: Props) {
  let title!: HTMLDivElement;
  const [tab, setTab] = createSignal<Tab>("Interpreter bindings");
  const [isAdding, setIsAdding] = createSignal(false);
  const state = createSettingsState(() => props.conn);
  const { isLoaded, isLoading, isSaving, loadError, applyErrors, changes } = state;
  onMount(() => void state.load());

  const hasChanges = () => changes().length > 0;
  const bindings = () => bindingRows(
    isLoaded() ? groupsFromSettings(state.settings()) : props.groups ?? [],
    props.note?.defaultInterpreterGroup ?? null,
  );
  const showsLiveBindings = () => tab() === "Interpreter bindings" && !isLoaded() && !!props.groups?.length;
  const restart = (settingId: string) => void restartInterpreter(state.api, settingId, props.noteId);
  // The keys of the dialog work only with the focus in it, and a button that goes away loses the focus.
  const focusTitle = () => title.focus();

  function openTab(next: Tab) {
    setIsAdding(false);
    setTab(next);
  }

  async function refresh() {
    if (isLoading()) return;
    if (hasChanges() && !await confirmDiscard()) return;
    await state.load();
  }

  function retry() {
    focusTitle();
    void refresh();
  }

  function addSetting(name: string, group: string) {
    if (state.draftSettings().some((s) => s.name === name)) return reportError(usedNameError(name));
    state.addSetting(name, group);
    setIsAdding(false);
  }

  async function save() {
    const ops = changes();
    if (ops.length === 0) return props.onClose();
    if (!state.check(ops) || !await confirmRestart(ops)) return;
    if (await state.save(ops)) props.onClose();
  }

  return (
    <Modal class="zep-settings" label="Zeppelin settings" onClose={props.onClose} busy={isSaving()} hasChanges={hasChanges}>
      {/* The title takes the first focus, so no tab has a focus ring before the user presses Tab. */}
      <div ref={title} class="modal-title" tabIndex={-1} autofocus>
        <TypeIcon type={props.conn.type} /> Zeppelin settings <span class="zs-conn">{props.conn.name}</span>
      </div>
      <Tabs tabs={TABS} active={tab()} onSelect={openTab} />
      <Show when={loadError() && !showsLiveBindings()}>
        <div class="error-banner"><span class="msg">{loadError()}</span><button onClick={retry}>Retry</button></div>
      </Show>
      <div class="zs-body">
        <Show when={isLoaded() || showsLiveBindings()} fallback={<Show when={isLoading()}><div class="nothing">Loading…</div></Show>}>
          <Switch>
            <Match when={tab() === "Interpreter bindings"}><BindingsTab rows={bindings()} restart={restart} /></Match>
            <Match when={tab() === "Dependencies"}>
              <DependenciesTab version={state.version()} settings={state.draftSettings()}
                openSetting={(id) => { state.select(id); openTab("Interpreter settings"); }} />
            </Match>
            <Match when={tab() === "Interpreter settings"}>
              <SettingsTab state={state} onRefresh={() => void refresh()} onAdd={() => setIsAdding(true)} restart={restart} onEmpty={focusTitle} />
            </Match>
            <Match when={tab() === "Repository settings"}>
              <RepositoriesTab state={state} onRefresh={() => void refresh()} onEmpty={focusTitle} />
            </Match>
          </Switch>
        </Show>
      </div>
      <Show when={isAdding()}>
        <AddSettingForm groups={Object.keys(state.groups())} onAdd={addSetting} onCancel={() => setIsAdding(false)} />
      </Show>
      <div class="zs-footer">
        <Show when={isSaving()}><span class="zs-progress">Applying changes…</span></Show>
        <Show when={applyErrors().length > 0}>
          <div class="zs-errors">
            <For each={applyErrors()}>{(e) => <div>{e.op}: {e.message}</div>}</For>
          </div>
        </Show>
        <span class="zs-spacer" />
        <button disabled={isSaving()} onClick={() => props.onClose()}>Cancel</button>
        <button class="primary" disabled={isSaving() || !isLoaded()} onClick={() => void save()}>Save</button>
      </div>
    </Modal>
  );
}
