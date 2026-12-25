import { Show } from "solid-js";
import { confirmDialog } from "../../../dialogs";
import ItemList from "./ItemList";
import { askNewName } from "./names";
import RepositoryEditor from "./RepositoryEditor";
import type { SettingsState } from "./settingsState";

interface Props {
  state: SettingsState;
  onRefresh: () => void;
  /** The last item is gone, so its button cannot keep the focus. */
  onEmpty: () => void;
}

export default function RepositoriesTab(props: Props) {
  const { currentRepo, draftRepos, addRepo, removeRepo } = props.state;

  async function add() {
    const id = await askNewName("New repository", (name) => draftRepos().some((r) => r.id === name));
    if (id) addRepo(id);
  }

  async function remove() {
    const repository = currentRepo();
    if (!repository || !await confirmDialog({ title: `Remove repository "${repository.id}"?`, confirmLabel: "Remove", danger: true })) return;
    removeRepo(repository.id);
    if (!currentRepo()) props.onEmpty();
  }

  return (
    <div class="zs-split">
      <ItemList items={draftRepos()} nameOf={(r) => r.id} noun="repositories"
        selectedId={props.state.selectedRepoId()} onSelect={props.state.selectRepo} isSaving={props.state.isSaving()}
        onRefresh={props.onRefresh} onAdd={() => void add()} onRemove={() => void remove()} />
      <div class="zs-right">
        <Show when={currentRepo()} fallback={<Show when={draftRepos().length > 0}><div class="zs-empty">Select a repository</div></Show>}>
          {(repository) => <RepositoryEditor repository={repository()} onPatch={props.state.patchRepo} />}
        </Show>
      </div>
    </div>
  );
}
