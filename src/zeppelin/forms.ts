import { createSignal } from "solid-js";
import type { ZeppelinForm, ZeppelinParagraph, ZeppelinParagraphSettings } from "./types";

export type FormKind = "text" | "password" | "select" | "checkbox";
export type FormValues = Record<string, unknown>;

const KINDS: Record<string, FormKind> = { TextBox: "text", Password: "password", Select: "select", CheckBox: "checkbox" };
const LITERAL_NAME = String.raw`(?:name\s*=\s*)?(?<quote>["'])(?<name>(?:(?!\k<quote>)[^\\\n])*)\k<quote>\s*[,)]`;
const PASSWORD_TEMPLATE = /\$\{\s*password\s*:(?<name>[^=}(]+)/g;
const PASSWORD_CALL = new RegExp(String.raw`\.\s*password\s*\(\s*${LITERAL_NAME}`, "g");
const COMPUTED_PASSWORD_CALL = new RegExp(String.raw`\.\s*password\s*\(\s*(?!${LITERAL_NAME}|[\s)])`);
const TEXT_TEMPLATE = /\$\{(?<name>[^=}(]+)/g;
const TEXT_CALL = new RegExp(String.raw`\bz\s*\.\s*(?:input|textbox)\s*\(\s*${LITERAL_NAME}`, "g");
const FORM_CALL = /\bz\s*\.\s*(?:input|textbox|select|checkbox|password)\s*\(/;

// The note rules agree with the export rules in ZeppelinHandlers.kt.
const NOTE_PASSWORD_CALL = new RegExp(String.raw`\.\s*(?:password|notePassword)\s*\(\s*${LITERAL_NAME}`, "g");
const COMPUTED_NOTE_PASSWORD_CALL = new RegExp(String.raw`\.\s*notePassword\s*\(\s*(?!${LITERAL_NAME}|[\s)])`);
const NOTE_TEXT_CALL = new RegExp(String.raw`\bz\s*\.\s*(?:input|textbox|noteInput|noteTextbox)\s*\(\s*${LITERAL_NAME}`, "g");
const NOTE_FORM_CALL = /\bz\s*\.\s*note(?:Input|Textbox|Select|Checkbox|Password)\s*\(/;
const TEXT_TYPE = "TextBox";
const PASSWORD_TYPE = "Password";

const cellForms = (cell: ZeppelinParagraph) => cell.settings?.forms ?? {};

/** The values can be arrays. */
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function visibleForms(cell: ZeppelinParagraph): string[] {
  return Object.entries(cellForms(cell)).filter(([, form]) => form.hidden !== true).map(([name]) => name);
}

const hasLiteralName = (name: string, text: string, patterns: RegExp[]) =>
  patterns.some(pattern => [...text.matchAll(pattern)].some(match => match.groups?.name.trim() === name));

function hasWord(word: string, text: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(String.raw`(?<![\p{L}\p{N}_])${escaped}(?![\p{L}\p{N}_])`, "u").test(text);
}

/** Zeppelin 0.12.1 sends no type. There, only the code shows that a form is a password. */
export function formKind(name: string, form: ZeppelinForm, text: string): FormKind {
  const kind = KINDS[form.type ?? ""];
  if (kind) return kind;
  if (form.options) return Array.isArray(form.defaultValue) ? "checkbox" : "select";
  return hasLiteralName(name, text, [PASSWORD_TEMPLATE, PASSWORD_CALL]) ? "password" : "text";
}

/**
 * A guess for a form that has no type: a computed password, or an old password that the code does not make now.
 * The result is only for the current text. A new template can show later that the form is not a password.
 */
export function canBePassword(name: string, form: ZeppelinForm, text: string): boolean {
  if (form.type || form.options || hasLiteralName(name, text, [TEXT_TEMPLATE, TEXT_CALL])) return false;
  return COMPUTED_PASSWORD_CALL.test(text) || !(hasWord(name, text) || FORM_CALL.test(text));
}

/** An edit can remove the template of a password, but its value is still saved. So a known password stays one. */
export function passwordNames(cell: ZeppelinParagraph, known?: ReadonlySet<string>, serverText = ""): ReadonlySet<string> {
  const isPassword = (name: string, form: ZeppelinForm) => known?.has(name) ||
    [cell.text ?? "", serverText].some(text => formKind(name, form, text) === "password");
  return new Set(Object.entries(cellForms(cell)).filter(([name, form]) => isPassword(name, form)).map(([name]) => name));
}

/** The known names stay, for the same reason as in passwordNames. */
export function notePasswordNames(forms: ZeppelinParagraphSettings["forms"], code: string, known: ReadonlySet<string>): ReadonlySet<string> {
  const found = Object.entries(forms ?? {}).filter(([name, form]) => !form.options &&
    (form.type === PASSWORD_TYPE || hasLiteralName(name, code, [PASSWORD_TEMPLATE, NOTE_PASSWORD_CALL])));
  return new Set([...known, ...found.map(([name]) => name)]);
}

function canBeNotePassword(name: string, code: string): boolean {
  if (hasLiteralName(name, code, [TEXT_TEMPLATE, NOTE_TEXT_CALL])) return false;
  return COMPUTED_NOTE_PASSWORD_CALL.test(code) || !(hasWord(name, code) || NOTE_FORM_CALL.test(code));
}

/** Zeppelin can give the type TextBox to each form of a note, so this type tells nothing. */
function noteFormType(name: string, form: ZeppelinForm, code: string, passwords: ReadonlySet<string>) {
  if (form.options) return form.type === TEXT_TYPE ? null : form.type;
  return passwords.has(name) || canBeNotePassword(name, code) ? PASSWORD_TYPE : TEXT_TYPE;
}

/** Gives the forms of a note as a cell, with a correct type for each form. */
export function noteFormCell(id: string, { params, forms }: ZeppelinParagraphSettings, code: string, passwords: ReadonlySet<string>): ZeppelinParagraph {
  const typed = Object.entries(forms ?? {}).map(([name, form]) => [name, { ...form, type: noteFormType(name, form, code, passwords) }]);
  return { id, settings: { params, forms: Object.fromEntries(typed) } };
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
    /**
     * Zeppelin replaces all saved values, so the result also has the values that did not change.
     * A helper function or a failed run can hide a form from the app, but its value must stay.
     */
    params(cell: ZeppelinParagraph): FormValues | undefined {
      const changed = changes(cell);
      if (!changed.length) return undefined;
      return { ...cell.settings?.params, ...Object.fromEntries(changed) };
    },
    /** Keeps a value that the user changed after the app sent the run. */
    accepted(cell: ZeppelinParagraph, sent: FormValues) {
      replace(cell.id, Object.fromEntries(Object.entries(editsOf(cell.id))
        .filter(([name, value]) => name in cellForms(cell) && !sameValue(value, sent[name]))));
    },
  };
}
