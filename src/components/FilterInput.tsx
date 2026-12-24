import { isComposingKey } from "../composition";

interface Props {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: (e: KeyboardEvent) => void;
  label?: string;
  title?: string;
  class?: string;
  disabled?: boolean;
}

/** The first Escape clears the text. The next one goes to the parent, for example to close a dialog. */
export function clearWithEscape(e: KeyboardEvent, value: string, onChange: (value: string) => void) {
  if (e.key !== "Escape" || value === "" || isComposingKey(e)) return;
  e.preventDefault();
  e.stopPropagation();
  onChange("");
}

export default function FilterInput(props: Props) {
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter" && !isComposingKey(e)) return props.onEnter?.(e);
    clearWithEscape(e, props.value, props.onChange);
  }

  return (
    <input
      type="search"
      class={props.class}
      placeholder={props.placeholder}
      aria-label={props.label ?? props.placeholder}
      title={props.title}
      disabled={props.disabled}
      spellcheck={false}
      value={props.value}
      onInput={(e) => props.onChange(e.currentTarget.value)}
      onKeyDown={onKeyDown}
    />
  );
}
