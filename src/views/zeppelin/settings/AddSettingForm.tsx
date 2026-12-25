import { createSignal, For, onMount } from "solid-js";

interface Props {
  groups: string[];
  onAdd: (name: string, group: string) => void;
  onCancel: () => void;
}

export default function AddSettingForm(props: Props) {
  let input!: HTMLInputElement;
  let group!: HTMLSelectElement;
  const [name, setName] = createSignal("");
  onMount(() => input.focus());

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (name().trim() && group.value) props.onAdd(name().trim(), group.value);
  }

  return (
    <form class="zs-add" onSubmit={submit}>
      <select ref={group} aria-label="Interpreter group">
        <For each={props.groups}>{(g) => <option value={g}>{g}</option>}</For>
      </select>
      <input ref={input} placeholder="Setting name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
      <button type="submit" disabled={!name().trim()}>Add</button>
      <button type="button" onClick={() => props.onCancel()}>Cancel</button>
    </form>
  );
}
