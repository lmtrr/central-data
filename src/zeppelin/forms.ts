import { createSignal } from "solid-js";
import type { ZeppelinForm, ZeppelinParagraph } from "./types";

export type FormKind = "text" | "password" | "select" | "checkbox";
export type FormValues = Record<string, unknown>;

const KINDS: Record<string, FormKind> = { TextBox: "text", Password: "password", Select: "select", CheckBox: "checkbox" };
const PASSWORD_TEMPLATE = /\$\{\s*password\s*:(?<name>[^=}(]+)/g;
const PASSWORD_CALL = /\.\s*password\s*\(\s*(?:name\s*=\s*)?(["'])(?<name>.*?)\1/g;
const FORM_CALL = /\.\s*(?:input|textbox|select|checkbox|password)\s*\(/;

const cellForms = (cell: ZeppelinParagraph) => cell.settings?.forms ?? {};

/** The values can be arrays. */
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function visibleForms(cell: ZeppelinParagraph): string[] {
  return Object.entries(cellForms(cell)).filter(([, form]) => form.hidden !== true).map(([name]) => name);
}

/** Zeppelin 0.12.1 sends no type. There, only the code shows that a form is a password. */
export function formKind(name: string, form: ZeppelinForm, text: string): FormKind {
  const kind = KINDS[form.type ?? ""];
  if (kind) return kind;
  if (form.options) return Array.isArray(form.defaultValue) ? "checkbox" : "select";
  const isPassword = [PASSWORD_TEMPLATE, PASSWORD_CALL]
    .some(pattern => [...text.matchAll(pattern)].some(match => match.groups?.name.trim() === name));
  return isPassword ? "password" : "text";
}

/** The code can compute the name of a form when it runs, so each form call can make each name. */
const codeCanMake = (name: string, text: string) => text.includes(name) || FORM_CALL.test(text);

/** The result is only for the current text. A new template can show later that the form is not a password. */
export function canBeOldPassword(name: string, form: ZeppelinForm, text: string): boolean {
  return !form.type && !form.options && !codeCanMake(name, text);
}

/** An edit can remove the template of a password, but its value is still saved. So a known password stays one. */
export function passwordNames(cell: ZeppelinParagraph, known?: ReadonlySet<string>, serverText = ""): ReadonlySet<string> {
  const isPassword = (name: string, form: ZeppelinForm) => known?.has(name) ||
    [cell.text ?? "", serverText].some(text => formKind(name, form, text) === "password");
  return new Set(Object.entries(cellForms(cell)).filter(([name, form]) => isPassword(name, form)).map(([name]) => name));
}

function serverValue(cell: ZeppelinParagraph, name: string): unknown {
  return cell.settings?.params?.[name] ?? cellForms(cell)[name]?.defaultValue;
}

/** A text field gives a string, also when the saved value is a number. */
function isServerValue(cell: ZeppelinParagraph, name: string, value: unknown): boolean {
  const saved = serverValue(cell, name);
  if (sameValue(value, saved)) return true;
  return !cellForms(cell)[name]?.options && value === String(saved ?? "");
}

/** A failed run does not list the forms that it did not reach, but their values must stay. */
function savedParams(cell: ZeppelinParagraph): FormValues {
  return Object.fromEntries(Object.entries(cell.settings?.params ?? {})
    .filter(([name]) => name in cellForms(cell) || codeCanMake(name, cell.text ?? "")));
}

/** Keeps the form values that the user changed and that did not run yet. */
export function formEdits() {
  const [edits, setEdits] = createSignal<ReadonlyMap<string, FormValues>>(new Map());
  const editsOf = (pid: string) => edits().get(pid) ?? {};
  const replace = (pid: string, values: FormValues) => setEdits(all => new Map(all).set(pid, values));

  /** A form can disappear after a change of the code. Then its value must not go to the server. */
  function changes(cell: ZeppelinParagraph): [string, unknown][] {
    return Object.entries(editsOf(cell.id))
      .filter(([name, value]) => name in cellForms(cell) && !isServerValue(cell, name, value));
  }

  return {
    value: (cell: ZeppelinParagraph, name: string): unknown => {
      const own = editsOf(cell.id);
      return name in own ? own[name] : serverValue(cell, name);
    },
    edit(cell: ZeppelinParagraph, name: string, value: unknown) {
      const { [name]: _replaced, ...others } = editsOf(cell.id);
      replace(cell.id, isServerValue(cell, name, value) ? others : { ...others, [name]: value });
    },
    isChanged: (cell: ZeppelinParagraph) => changes(cell).length > 0,
    /** Zeppelin replaces all saved values, so the result also has the values that did not change. */
    params(cell: ZeppelinParagraph): FormValues | undefined {
      const changed = changes(cell);
      if (!changed.length) return undefined;
      return { ...savedParams(cell), ...Object.fromEntries(changed) };
    },
    /** Keeps a value that the user changed after the app sent the run. */
    accepted(cell: ZeppelinParagraph, sent: FormValues) {
      replace(cell.id, Object.fromEntries(Object.entries(editsOf(cell.id))
        .filter(([name, value]) => name in cellForms(cell) && !sameValue(value, sent[name]))));
    },
  };
}
