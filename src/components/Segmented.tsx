import { For } from "solid-js";

interface SegmentedProps<T extends string> {
  /** The name of the group for a screen reader. */
  label: string;
  choices: readonly T[];
  value: T;
  onPick: (choice: T) => void;
  /** The text of a choice when it is different from the value. */
  text?: (choice: T) => string;
}

/** A row of buttons that shows all choices, with one active choice. */
export default function Segmented<T extends string>(props: SegmentedProps<T>) {
  const isActive = (choice: T) => props.value === choice;
  return (
    <div class="segmented" role="group" aria-label={props.label}>
      <For each={props.choices}>
        {(choice) => (
          <button classList={{ active: isActive(choice) }} aria-pressed={isActive(choice)} onClick={() => props.onPick(choice)}>
            {props.text?.(choice) ?? choice}
          </button>
        )}
      </For>
    </div>
  );
}
