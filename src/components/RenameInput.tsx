import { onMount } from "solid-js";
import { isComposingKey } from "../composition";
import { keepKeys } from "../keys";

interface Props {
  name: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}

// The name of a row that the user edits in place, as in Finder: Enter keeps it, Escape drops it.
export default function RenameInput(props: Props) {
  let input: HTMLInputElement | undefined;
  let finished = false;

  onMount(() => {
    input?.focus();
    input?.select();
  });

  function finish(keep: boolean) {
    if (finished) return;
    finished = true;
    if (keep) props.onCommit(input?.value ?? props.name);
    else props.onCancel();
  }

  return (
    <input
      class="tree-rename"
      aria-label="Name"
      ref={input}
      value={props.name}
      onClick={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        keepKeys(e);
        if (isComposingKey(e)) return;
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
    />
  );
}
