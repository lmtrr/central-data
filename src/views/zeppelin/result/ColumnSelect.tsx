import { createEffect, For, type JSX } from "solid-js";

/** Selects a column of a result by its index. */
export default function ColumnSelect(props: {
  headers: string[]; value: number; onPick: (index: number) => void;
  /** The text before the name of the column. */
  prefix: string;
  label: string;
  title?: string;
  /** A first option that is not a column. */
  children?: JSX.Element;
}) {
  let select!: HTMLSelectElement;
  // A change of the options can move the selection, and a select ignores a value that has no option yet.
  createEffect(() => {
    if (props.headers.length > 0) select.value = String(props.value);
  });
  return (
    <select ref={select} aria-label={props.label} title={props.title} onChange={(e) => props.onPick(Number(e.currentTarget.value))}>
      {props.children}
      <For each={props.headers}>{(header, i) => <option value={i()}>{props.prefix}: {header}</option>}</For>
    </select>
  );
}
