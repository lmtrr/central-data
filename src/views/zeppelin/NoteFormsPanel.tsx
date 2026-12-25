import { createUniqueId, Show } from "solid-js";
import { visibleForms, type formEdits } from "../../zeppelin/forms";
import CellForms from "./CellForms";
import type { createNoteForms } from "./noteForms";

const NEEDS_LIVE = "The app needs the live connection to change these values.";

interface Props {
  noteForms: ReturnType<typeof createNoteForms>;
  edits: ReturnType<typeof formEdits>;
  /** The value is undefined until the app knows if there is a live connection. */
  hasLive: boolean | undefined;
}

/** The form values that all cells of the note share. */
export default function NoteFormsPanel(props: Props) {
  const label = createUniqueId();
  const { cell, passwords, save, discard } = props.noteForms;
  const isOffline = () => props.hasLive === false;
  return (
    <Show when={visibleForms(cell()).length}>
      <div class="note-forms" role="group" aria-labelledby={label} onFocusOut={() => void save()}>
        <span id={label}>Values for all cells</span>
        <CellForms cell={cell()} passwords={passwords()} value={(name) => props.edits.value(cell(), name)}
          edit={(name, value) => props.edits.edit(cell(), name, value)}
          disabled={!props.hasLive} run={() => void save()} />
        <span role="status">{isOffline() ? NEEDS_LIVE : ""}</span>
        <Show when={isOffline() && props.edits.isChanged(cell())}>
          {/* A click must not move the focus, because a field without focus starts a save. */}
          <button onMouseDown={(e) => e.preventDefault()} onClick={discard}>Discard changes</button>
        </Show>
      </div>
    </Show>
  );
}
