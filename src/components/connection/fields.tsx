import { Show, type JSX } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import type { ConnectionForm } from "../../connections/form";
import type { FormState, SectionName } from "./formState";

type TextName = { [K in keyof ConnectionForm]: ConnectionForm[K] extends string ? K : never }[keyof ConnectionForm];
type CheckName = { [K in keyof ConnectionForm]: ConnectionForm[K] extends boolean ? K : never }[keyof ConnectionForm];

export function Field(props: { label: string; error?: string; children: JSX.Element }) {
  return (
    <label class="cf-row">
      <span class="cf-label">{props.label}</span>
      <span class="cf-field">
        {props.children}
        <Show when={props.error}><span class="cf-error">{props.error}</span></Show>
      </span>
    </label>
  );
}

export function TextInput(props: { form: FormState; name: TextName; placeholder?: string; disabled?: boolean; autofocus?: boolean }) {
  return (
    <input
      value={props.form.values()[props.name]}
      placeholder={props.placeholder}
      disabled={props.disabled}
      autofocus={props.autofocus}
      onInput={(e) => props.form.patch({ [props.name]: e.currentTarget.value })}
    />
  );
}

export function TextField(props: {
  form: FormState; name: TextName; label: string; placeholder?: string; autofocus?: boolean;
  hint?: string;
  /** The hint has more than one line. */
  wrap?: boolean;
}) {
  return (
    <Field label={props.label} error={props.form.errors()[props.name]}>
      <TextInput form={props.form} name={props.name} placeholder={props.placeholder} autofocus={props.autofocus} />
      <Show when={props.hint}>
        <span class="cf-hint" classList={{ "cf-hint-wrap": props.wrap }}>{props.hint}</span>
      </Show>
    </Field>
  );
}

export function CheckBox(props: { form: FormState; name: CheckName; label: string }) {
  return (
    <label class="cf-check">
      <input
        type="checkbox"
        checked={props.form.values()[props.name]}
        onChange={(e) => props.form.patch({ [props.name]: e.currentTarget.checked })}
      />
      {props.label}
    </label>
  );
}

export function CheckField(props: { form: FormState; name: CheckName; label: string }) {
  return (
    <div class="cf-row">
      <span class="cf-label" />
      <span class="cf-field"><CheckBox {...props} /></span>
    </div>
  );
}

export function Section(props: { form: FormState; name: SectionName; title: string; children: JSX.Element }) {
  const isOpen = () => props.form.isOpen(props.name);
  return (
    <div class="cf-section">
      <button type="button" class={`cf-section-head ${isOpen() ? "open" : ""}`} aria-expanded={isOpen()}
        onClick={() => props.form.toggleSection(props.name)}>
        <ChevronRight size={13} class="cf-section-arrow" />
        <span>{props.title}</span>
        <span class="cf-rule" />
      </button>
      <Show when={isOpen()}><div class="cf-section-body">{props.children}</div></Show>
    </div>
  );
}
