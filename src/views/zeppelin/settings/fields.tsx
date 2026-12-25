import { createEffect, Match, Switch } from "solid-js";
import type { ZeppelinInterpreterProperty, ZeppelinPropertyValue } from "../../../zeppelin/types";

const parseList = (text: string) => text.split(",").map((x) => x.trim()).filter(Boolean);

/** A list as one line of text. */
export function CommaListInput(props: {
  values: string[];
  onChange: (values: string[]) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  let input!: HTMLInputElement;
  // The text "a," gives the same list as "a". The input keeps its text, so the user can type the comma.
  createEffect(() => {
    if (parseList(input.value).join() !== props.values.join()) input.value = props.values.join(", ");
  });
  return (
    <input ref={input} aria-label={props.label} placeholder={props.placeholder} disabled={props.disabled}
      onInput={(e) => props.onChange(parseList(e.currentTarget.value))} />
  );
}

export function PropertyEditor(props: { label: string; property: ZeppelinInterpreterProperty; onChange: (value: ZeppelinPropertyValue) => void }) {
  const type = () => props.property.type ?? "string";
  const value = () => String(props.property.value ?? "");
  const inputType = () => (type() === "password" || type() === "number" ? type() : "text");
  return (
    <Switch fallback={<input aria-label={props.label} type={inputType()} value={value()} onInput={(e) => props.onChange(e.currentTarget.value)} />}>
      <Match when={type() === "checkbox"}>
        <input aria-label={props.label} type="checkbox" checked={value() === "true"}
          onChange={(e) => {
            const { checked } = e.currentTarget;
            props.onChange(typeof props.property.value === "string" ? String(checked) : checked);
          }} />
      </Match>
      <Match when={type() === "textarea"}>
        <textarea aria-label={props.label} rows={2} value={value()} onInput={(e) => props.onChange(e.currentTarget.value)} />
      </Match>
    </Switch>
  );
}

export function EmptyTableRow(props: { columns: number; text: string }) {
  return <tr><td colspan={props.columns}><div class="zs-empty">{props.text}</div></td></tr>;
}
