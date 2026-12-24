import { createSignal } from "solid-js";
import type { ZeppelinForm, ZeppelinParagraph } from "./types";

export type FormKind = "text" | "password" | "select" | "checkbox";
export type FormValues = Record<string, unknown>;

const KINDS: Record<string, FormKind> = { TextBox: "text", Password: "password", Select: "select", CheckBox: "checkbox" };
const PASSWORD_NAMES = /\$\{\s*password\s*:([^=}(]+)/g;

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
  const isPassword = [...text.matchAll(PASSWORD_NAMES)].some(match => match[1].trim() === name);
  return isPassword ? "password" : "text";
}

function serverValue(cell: ZeppelinParagraph, name: string): unknown {
  return cell.settings?.params?.[name] ?? cellForms(cell)[name]?.defaultValue;
}

/** Keeps the form values that the user changed and that did not run yet. */
export function formEdits() {
  const [edits, setEdits] = createSignal<ReadonlyMap<string, FormValues>>(new Map());
  const editsOf = (pid: string) => edits().get(pid) ?? {};
  const replace = (pid: string, values: FormValues) => setEdits(all => new Map(all).set(pid, values));

  /** A form can disappear after a change of the code. Then its value must not go to the server. */
  function changes(cell: ZeppelinParagraph): [string, unknown][] {
    return Object.entries(editsOf(cell.id))
      .filter(([name, value]) => name in cellForms(cell) && !sameValue(value, serverValue(cell, name)));
  }

  return {
    value: (cell: ZeppelinParagraph, name: string): unknown => {
      const own = editsOf(cell.id);
      return name in own ? own[name] : serverValue(cell, name);
    },
    edit(cell: ZeppelinParagraph, name: string, value: unknown) {
      const { [name]: _replaced, ...others } = editsOf(cell.id);
      replace(cell.id, sameValue(value, serverValue(cell, name)) ? others : { ...others, [name]: value });
    },
    isChanged: (cell: ZeppelinParagraph) => changes(cell).length > 0,
    /** Zeppelin replaces all saved values, so the result also has the values that did not change. */
    params(cell: ZeppelinParagraph): FormValues | undefined {
      const changed = changes(cell);
      if (!changed.length) return undefined;
      const saved = Object.entries(cell.settings?.params ?? {}).filter(([name]) => name in cellForms(cell));
      return Object.fromEntries([...saved, ...changed]);
    },
    /** Keeps a value that the user changed after the app sent the run. */
    accepted(cell: ZeppelinParagraph, sent: FormValues) {
      replace(cell.id, Object.fromEntries(Object.entries(editsOf(cell.id))
        .filter(([name, value]) => name in cellForms(cell) && !sameValue(value, sent[name]))));
    },
  };
}
