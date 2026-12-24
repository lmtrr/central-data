import { createComputed, createEffect, createMemo, For, Index, Match, on, Show, Switch } from "solid-js";
import { isComposingKey } from "../../composition";
import { canBePassword, formKind, sameValue, visibleForms } from "../../zeppelin/forms";
import type { ZeppelinForm, ZeppelinFormOption, ZeppelinParagraph } from "../../zeppelin/types";

interface FieldProps {
  label: string;
  value: unknown;
  disabled: boolean;
  change: (value: unknown) => void;
}

interface Props {
  cell: ZeppelinParagraph;
  passwords: ReadonlySet<string> | undefined;
  value: (name: string) => unknown;
  edit: (name: string, value: unknown) => void;
  disabled: boolean;
  run: () => void;
  onFocus?: () => void;
}

const optionLabel = (option: ZeppelinFormOption) => option.displayName || String(option.value);

/** A browser drops the focus of a field when the field gets disabled. */
function keepFocus(field: HTMLElement, disabled: () => boolean) {
  const locked = createMemo(disabled);
  let hadFocus = false;
  // An effect would run after the page disabled the field.
  createComputed(on(locked, isLocked => { if (isLocked) hadFocus = document.activeElement === field; }));
  createEffect(on(locked, isLocked => {
    const isFree = !document.activeElement || document.activeElement === document.body;
    if (!isLocked && hadFocus && isFree) field.focus({ preventScroll: true });
  }));
}

function TextField(props: FieldProps & { password: boolean; run: () => void }) {
  return (
    <label class="cell-form">
      <span>{props.label}</span>
      <input type={props.password ? "password" : "text"} autocomplete="off" spellcheck={false}
        value={String(props.value ?? "")} readOnly={props.disabled}
        onInput={(e) => props.change(e.currentTarget.value)}
        onKeyDown={(e) => {
          // The notebook handles Shift+Enter.
          if (e.key !== "Enter" || e.shiftKey || isComposingKey(e)) return;
          e.preventDefault();
          if (!props.disabled) props.run();
        }} />
    </label>
  );
}

function SelectField(props: FieldProps & { options: ZeppelinFormOption[] }) {
  const selected = () => props.options.findIndex(option => sameValue(option.value, props.value));
  return (
    <label class="cell-form">
      <span>{props.label}</span>
      {/* An option of the page has only a text value. The index keeps the type of the real value. */}
      <select ref={el => keepFocus(el, () => props.disabled)} disabled={props.disabled}
        onChange={(e) => props.change(props.options[Number(e.currentTarget.value)].value)}>
        <Show when={selected() < 0}><option value="" disabled selected /></Show>
        <Index each={props.options}>
          {(option, i) => <option value={i} selected={i === selected()}>{optionLabel(option())}</option>}
        </Index>
      </select>
    </label>
  );
}

function CheckboxField(props: FieldProps & { options: ZeppelinFormOption[] }) {
  const isChecked = (option: ZeppelinFormOption) =>
    Array.isArray(props.value) && props.value.some(value => sameValue(value, option.value));
  const toggle = (index: number, checked: boolean) => props.change(
    props.options.filter((option, i) => i === index ? checked : isChecked(option)).map(option => option.value));
  return (
    <div class="cell-form" role="group" aria-label={props.label}>
      <span>{props.label}</span>
      <Index each={props.options}>
        {(option, i) => (
          <label>
            <input type="checkbox" ref={el => keepFocus(el, () => props.disabled)}
              checked={isChecked(option())} disabled={props.disabled}
              onChange={(e) => toggle(i, e.currentTarget.checked)} />
            {optionLabel(option())}
          </label>
        )}
      </Index>
    </div>
  );
}

/** The fields of the dynamic forms of a cell or of a note. For a note, `run` saves the values. */
export default function CellForms(props: Props) {
  // A server event brings new form objects. The names stay equal, so a field keeps its focus.
  const names = createMemo(() => visibleForms(props.cell));

  function field(name: string) {
    const form = createMemo<ZeppelinForm>(last => props.cell.settings?.forms?.[name] ?? last, {});
    const text = () => props.cell.text ?? "";
    const kind = createMemo(() => formKind(name, form(), text()));
    const isPassword = () =>
      kind() === "password" || !!props.passwords?.has(name) || canBePassword(name, form(), text());
    const options = () => form().options ?? [];
    const shared = {
      get label() { return form().displayName || name; },
      get value() { return props.value(name); },
      get disabled() { return props.disabled; },
      change: (value: unknown) => props.edit(name, value),
    };
    const choose = (value: unknown) => {
      props.edit(name, value);
      if (props.cell.config?.runOnSelectionChange !== false) props.run();
    };
    return (
      <Switch fallback={<TextField {...shared} password={isPassword()} run={props.run} />}>
        <Match when={kind() === "select"}><SelectField {...shared} change={choose} options={options()} /></Match>
        <Match when={kind() === "checkbox"}><CheckboxField {...shared} change={choose} options={options()} /></Match>
      </Switch>
    );
  }

  return (
    <Show when={names().length}>
      <div class="cell-forms" onFocusIn={() => props.onFocus?.()}>
        <For each={names()}>{field}</For>
      </div>
    </Show>
  );
}
