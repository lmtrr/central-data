import { Show } from "solid-js";
import SearchIcon from "lucide-solid/icons/search";
import X from "lucide-solid/icons/x";
import { isComposingKey } from "../composition";

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onArrowDown: () => void;
}

export default function FilterField(props: Props) {
  let input!: HTMLInputElement;

  function onKeyDown(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      props.onArrowDown();
      return;
    }
    if (e.key !== "Escape" || props.value === "") return;
    e.preventDefault();
    e.stopPropagation();
    props.onChange("");
  }

  function clear() {
    props.onChange("");
    input.focus();
  }

  return (
    <div class="explorer-filter">
      <SearchIcon size={14} class="explorer-filter-icon" />
      <input
        ref={input}
        placeholder={props.label}
        aria-label={props.label}
        value={props.value}
        onInput={(e) => props.onChange(e.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      <Show when={props.value !== ""}>
        <button class="icon-btn" aria-label="Clear filter" title="Clear filter" onClick={clear}><X /></button>
      </Show>
    </div>
  );
}
