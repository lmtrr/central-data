import { createSignal, For, Show } from "solid-js";
import Modal from "./Modal";

const [open, setOpen] = createSignal(false);

export const showShortcuts = () => setOpen(true);

const GROUPS: { title: string; shortcuts: [keys: string, action: string][] }[] = [
  { title: "App", shortcuts: [
    ["⌘K", "Search connections, tabs and commands"],
    ["⌘F", "Go to the filter or the search"],
    ["⌘R", "Refresh the open tab"],
    ["⌘B", "Show or hide the sidebar"],
    ["⌘,", "Settings"],
    ["⌘+ ⌘− ⌘0", "Change the size of the interface"],
    ["⌘/", "Show this list"],
  ] },
  { title: "Tabs", shortcuts: [
    ["⌘1 to ⌘9", "Go to a tab"],
    ["⌘[ ⌘]", "Go back or forward"],
    ["⌘W", "Close the tab"],
    ["⇧⌘T", "Open the closed tab again"],
    ["⌥⇧← ⌥⇧→", "Move the tab with the focus"],
  ] },
  { title: "Tables", shortcuts: [
    ["⌘C", "Copy the selected rows"],
    ["⌘A", "Select all files"],
    ["⌘↑", "Go to the parent folder"],
  ] },
  { title: "Connections", shortcuts: [
    ["⌘O", "Open the connection"],
    ["↩", "Rename"],
    ["⌘D", "Duplicate"],
    ["⌘⌫", "Remove"],
    ["⇧⌘N", "New group"],
  ] },
  { title: "Notebook", shortcuts: [
    ["⇧↩", "Run the cell"],
    ["⌃⌥B", "Insert a cell"],
    ["⇧⌘M", "Join with the next cell"],
    ["⌥↑ ⌥↓", "Go to the previous or the next cell"],
    ["⌥⌘↑ ⌥⌘↓", "Move the cell"],
    ["⌘/", "Add or remove a comment in the editor"],
    ["⌘[ ⌘]", "Change the indent in the editor"],
    ["⎋", "Leave the editor"],
    ["⇧⌘F", "Find in all cells"],
    ["⇧⌘O", "Go to a symbol"],
    ["⌥⇧U", "Find usages"],
  ] },
];

export default function ShortcutsDialog() {
  const close = () => setOpen(false);
  return (
    <Show when={open()}>
      <Modal class="shortcuts" label="Keyboard shortcuts" onClose={close}>
        <div class="modal-title">Keyboard shortcuts</div>
        <div class="modal-body">
          <For each={GROUPS}>{(group) => (
            <section>
              <h3>{group.title}</h3>
              <dl>
                <For each={group.shortcuts}>{([keys, action]) => <div><dt>{action}</dt><dd class="kbd">{keys}</dd></div>}</For>
              </dl>
            </section>
          )}</For>
        </div>
        <div class="modal-footer">
          <span class="modal-footer-gap" />
          <button autofocus class="primary" onClick={close}>Close</button>
        </div>
      </Modal>
    </Show>
  );
}
