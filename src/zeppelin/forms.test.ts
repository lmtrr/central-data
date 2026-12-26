import { describe, expect, it } from "vitest";
import { noteFormCell, notePasswordNames, passwordNames } from "./forms";
import type { ZeppelinForm, ZeppelinParagraph } from "./types";

const cell = (text: string, forms: Record<string, ZeppelinForm>): ZeppelinParagraph => ({ id: "p", text, settings: { forms } });

describe("the passwords of a cell", () => {
  it("finds a password from its type or from its template", () => {
    const forms = { typed: { type: "Password" }, old: {}, city: {} };
    expect([...passwordNames(cell("${password:old} ${city}", forms))]).toEqual(["typed", "old"]);
  });

  it("keeps a password after an edit removed its template", () => {
    const edited = cell("SELECT 1", { pw: {}, city: {} });
    expect([...passwordNames(edited)]).toEqual([]);
    expect([...passwordNames(edited, new Set(["pw"]))]).toEqual(["pw"]);
    expect([...passwordNames(edited, undefined, "${password:pw}")]).toEqual(["pw"]);
  });

  it("forgets a password that has no form now", () => {
    expect([...passwordNames(cell("", {}), new Set(["pw"]))]).toEqual([]);
  });
});

describe("the forms of a note", () => {
  const types = (forms: Record<string, ZeppelinForm>, code: string, known: string[] = []) => {
    const passwords = notePasswordNames(forms, code, new Set(known));
    const typed = noteFormCell("n", { params: {}, forms }, code, passwords).settings?.forms ?? {};
    return Object.fromEntries(Object.entries(typed).map(([name, form]) => [name, form.type]));
  };

  it("shows a value as text only when the code proves that it is not a password", () => {
    const forms = { city: { type: "TextBox" }, area: { type: "TextBox" }, other: { type: "TextBox" } };
    expect(types(forms, '$${city} z.noteTextbox("area")')).toEqual({ city: "TextBox", area: "TextBox", other: "Password" });
  });

  it("keeps a password hidden when the code also uses its name as text", () => {
    expect(types({ pw: { type: "Password" } }, "$${pw}")).toEqual({ pw: "Password" });
    expect(types({ pw: { type: "TextBox" } }, '$${pw} z.notePassword("pw")')).toEqual({ pw: "Password" });
    expect(types({ pw: { type: "TextBox" } }, "$${pw}", ["pw"])).toEqual({ pw: "Password" });
  });

  it("keeps the type of a form with options, but not a type that has no options", () => {
    const options = [{ value: "a" }];
    expect(types({ a: { type: "Select", options }, b: { type: "TextBox", options }, c: { type: "Password", options } }, ""))
      .toEqual({ a: "Select", b: null, c: null });
  });
});
