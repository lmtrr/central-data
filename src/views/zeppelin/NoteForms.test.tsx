// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { headerActions } from "../../breadcrumb";
import type { Connection } from "../../connections/types";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { messages } from "../../status";
import { setState } from "../../store";
import type { ZeppelinForm, ZeppelinNote, ZeppelinParagraph } from "../../zeppelin/types";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  api.mockReset();
});

const SAVE = "zeppelin.live.noteParams";
const RUN = "zeppelin.paragraph.run";
const RUN_ALL = "zeppelin.note.runAll";
const HINT = "The app needs the live connection to change these values.";
const LABEL = "Values for all cells";
const DISCARD = "Discard changes";
const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

const city = { displayName: "city", defaultValue: "Hue", hidden: false };
const day = { displayName: "Day", defaultValue: 1, hidden: false, options: [{ value: 1 }, { value: 2, displayName: "Tuesday" }] };
const checks = { displayName: "c", defaultValue: ["a"], hidden: false, options: [{ value: "a" }, { value: "b" }] };
const pw = { displayName: "pw", defaultValue: "", hidden: false, type: "TextBox" };
const CODE = "%md $${city=Hue} $${day(Day)=1,1|2(Tuesday)} $${checkbox:c=a,a|b}";
const noteForms: Record<string, ZeppelinForm> = { city, day, c: checks };

function deferred() {
  let resolve!: (value: null) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<null>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const send = (op: string, data: unknown) =>
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op, data } });
const sendForms = (params: Record<string, unknown>, forms = noteForms) => send("SAVE_NOTE_FORMS", { formsData: { params, forms } });
const calls = (method: string) => api.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const savedParams = () => calls(SAVE).map(({ params }) => params);

async function openNote(change: Partial<ZeppelinNote> = {}, replies: Record<string, () => unknown> = {}) {
  const paragraphs: ZeppelinParagraph[] = [{ id: "a", text: CODE, status: "FINISHED" }];
  const note = { id: "n", name: "Test", noteParams: { city: "Hanoi" }, noteForms, paragraphs, ...change };
  api.mockImplementation(async (method) => {
    if (replies[method]) return replies[method]();
    if (method === "zeppelin.note.get") return structuredClone(note);
    if (method === "zeppelin.paragraph.get") return structuredClone(note.paragraphs[0]);
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    return null;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await ui.findByLabelText("Run cell 1");
  await settle();
  const field = <T extends HTMLElement = HTMLInputElement>(label: string) => ui.getByLabelText<T>(label);
  return { ...ui, field, type: (label: string, value: string) => fireEvent.input(field(label), { target: { value } }) };
}

it("shows the saved values of the note above the first cell", async () => {
  const { field, getByRole, container } = await openNote();
  const row = getByRole("group", { name: LABEL });
  expect(document.getElementById(row.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(LABEL);
  expect(row.compareDocumentPosition(container.querySelector(".pcell")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(field("city").value).toBe("Hanoi");
  expect(field<HTMLSelectElement>("Day").selectedOptions[0].text).toBe("1");
  expect([field("a").checked, field("b").checked]).toEqual([true, false]);
});

it("shows no row when all forms of the note are hidden", async () => {
  const { queryByRole } = await openNote({ noteForms: { city: { ...city, hidden: true } } });
  expect(queryByRole("group", { name: LABEL })).toBeNull();
});

it("saves a text with the other saved values on Enter, and starts no run", async () => {
  const { field, type } = await openNote({ noteParams: { city: "Hanoi", other: 1 } });
  type("city", "Hue");
  fireEvent.keyDown(field("city"), { key: "Enter" });
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hue", other: 1 }]));
  await settle();
  expect(field("city").value).toBe("Hue");
  expect(calls(RUN)).toHaveLength(0);
});

it("saves a text when the field loses the focus, but only after a change", async () => {
  const { field, type } = await openNote();
  fireEvent.focusOut(field("city"));
  await settle();
  expect(calls(SAVE)).toHaveLength(0);
  type("city", "Hue");
  fireEvent.focusOut(field("city"));
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hue" }]));
});

it("saves a selection and a checkbox immediately", async () => {
  const { field } = await openNote();
  const select = field<HTMLSelectElement>("Day");
  select.selectedIndex = 1;
  fireEvent.change(select);
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hanoi", day: 2 }]));
  fireEvent.click(field("b"));
  await waitFor(() => expect(savedParams()[1]).toEqual({ city: "Hanoi", day: 2, c: ["a", "b"] }));
});

it("saves the old value again when the user goes back to it during a save", async () => {
  const first = deferred();
  const answers = [first.promise];
  const { field } = await openNote({}, { [SAVE]: () => answers.shift() ?? null });
  fireEvent.click(field("b"));
  await waitFor(() => expect(calls(SAVE)).toHaveLength(1));
  fireEvent.click(field("b"));
  first.resolve(null);
  await waitFor(() => expect(savedParams()[1]).toEqual({ city: "Hanoi", c: ["a"] }));
  expect(field("b").checked).toBe(false);
});

/** Types "Hue" and starts a save that ends when the test resolves the result. */
async function startSave(noteParams: Record<string, unknown>) {
  const save = deferred();
  const answers = [save.promise];
  const ui = await openNote({ noteParams }, { [SAVE]: () => answers.shift() ?? null });
  ui.type("city", "Hue");
  fireEvent.focusOut(ui.field("city"));
  await waitFor(() => expect(calls(SAVE)).toHaveLength(1));
  return { ...ui, save };
}

it("keeps an edit when a broadcast with the old values arrives during a save", async () => {
  const { field, type, save } = await startSave({ city: "Hanoi" });
  type("city", "Hanoi");
  sendForms({ city: "Hanoi" });
  sendForms({ city: "Hue" });
  save.resolve(null);
  await settle();
  expect(field("city").value).toBe("Hanoi");
  fireEvent.focusOut(field("city"));
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hue" }, { city: "Hanoi" }]));
});

it("keeps the change of another client that arrives between the broadcast and the reply of a save", async () => {
  const { field, save } = await startSave({ city: "Hanoi", day: 1 });
  sendForms({ day: 1, city: "Hue" });
  sendForms({ day: 2, city: "Hue" });
  save.resolve(null);
  await settle();
  expect(field<HTMLSelectElement>("Day").selectedOptions[0].text).toBe("Tuesday");
});

const sendStatus = (status: string) => send("PARAGRAPH", { paragraph: { id: "a", text: CODE, status } });

/** Saves the city "Hanoi" during a run that started with the city "Hue". The first save has the first answer. */
async function saveDuringRun(...answers: (() => unknown)[]) {
  const ui = await openNote({ noteParams: { city: "Hue", other: 1 } }, { [SAVE]: () => answers.shift()?.() ?? null });
  sendStatus("RUNNING");
  ui.type("city", "Hanoi");
  fireEvent.focusOut(ui.field("city"));
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hanoi", other: 1 }]));
  sendForms({ city: "Hanoi", other: 1 });
  await settle();
  return ui;
}

it("saves a value again when the end of the run puts the old value back", async () => {
  const { field } = await saveDuringRun();
  sendForms({ city: "Hue", other: 2 });
  sendStatus("FINISHED");
  await waitFor(() => expect(savedParams().slice(1)).toEqual([{ city: "Hanoi", other: 2 }]));
  await settle();
  expect(field("city").value).toBe("Hanoi");
  expect(calls(SAVE)).toHaveLength(2);
});

it("saves a value again when the run ends before the reply of the save", async () => {
  const save = deferred();
  const { field } = await saveDuringRun(() => save.promise);
  sendForms({ city: "Hue", other: 1 });
  sendStatus("FINISHED");
  save.resolve(null);
  await waitFor(() => expect(savedParams().slice(1)).toEqual([{ city: "Hanoi", other: 1 }]));
  await settle();
  expect(field("city").value).toBe("Hanoi");
  expect(calls(SAVE)).toHaveLength(2);
});

it("saves an earlier value again when the run ends during the save of another value", async () => {
  const second = deferred();
  const { field } = await saveDuringRun(() => null, () => second.promise);
  fireEvent.click(field("b"));
  await waitFor(() => expect(calls(SAVE)).toHaveLength(2));
  sendForms({ city: "Hanoi", other: 1, c: ["a", "b"] });
  sendForms({ city: "Hue", other: 1 });
  sendStatus("FINISHED");
  second.resolve(null);
  await waitFor(() => expect(savedParams().slice(2)).toEqual([{ city: "Hanoi", other: 1, c: ["a", "b"] }]));
});

it.each(["Saigon", "Hue"])("saves the value %s of a later cell again when the end of that cell puts the value of its start back", async (later) => {
  const sendCell = (id: string, status: string) => send("PARAGRAPH", { paragraph: { id, text: CODE, status } });
  const paragraphs = ["a", "b"].map((id) => ({ id, text: CODE, status: "FINISHED" }));
  const { field, type } = await openNote({ noteParams: { city: "Hue" }, paragraphs });
  const save = async (value: string) => {
    type("city", value);
    fireEvent.focusOut(field("city"));
    await waitFor(() => expect(savedParams().at(-1)).toEqual({ city: value }));
    sendForms({ city: value });
    await settle();
  };
  sendCell("a", "RUNNING");
  sendCell("b", "PENDING");
  await save("Hanoi");
  sendForms({ city: "Hue" });
  sendCell("a", "FINISHED");
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hanoi" }, { city: "Hanoi" }]));
  sendForms({ city: "Hanoi" });
  sendCell("b", "RUNNING");
  await save(later);
  sendForms({ city: "Hanoi" });
  sendCell("b", "FINISHED");
  await waitFor(() => expect(savedParams().slice(3)).toEqual([{ city: later }]));
  await settle();
  expect(field("city").value).toBe(later);
});

it("takes a third value of another client during a run", async () => {
  const { field } = await saveDuringRun();
  sendForms({ city: "Saigon", other: 1 });
  sendStatus("FINISHED");
  await settle();
  expect(field("city").value).toBe("Saigon");
  expect(calls(SAVE)).toHaveLength(1);
});

it("saves a value again only when a run ends, so two clients do not overwrite each other without end", async () => {
  await saveDuringRun();
  sendForms({ city: "Hue", other: 1 });
  await settle();
  expect(calls(SAVE)).toHaveLength(1);
  sendStatus("FINISHED");
  await waitFor(() => expect(savedParams().slice(1)).toEqual([{ city: "Hanoi", other: 1 }]));
});

it("does not save the text that the user types in a different field when it saves a value again", async () => {
  const { field, type } = await saveDuringRun();
  const forms = { ...noteForms, district: { displayName: "district", defaultValue: "Center", hidden: false } };
  sendForms({ city: "Hanoi", other: 1 }, forms);
  type("district", "Ce");
  sendForms({ city: "Hue", other: 1 }, forms);
  sendStatus("FINISHED");
  await waitFor(() => expect(savedParams().slice(1)).toEqual([{ city: "Hanoi", other: 1 }]));
  await settle();
  expect(field("district").value).toBe("Ce");
});

it("forgets a saved value when a full read of the note has a third value", async () => {
  await saveDuringRun();
  const paragraphs = [{ id: "a", text: CODE, status: "RUNNING" }];
  send("NOTE", { note: { id: "n", name: "Test", noteParams: { city: "Saigon", other: 1 }, noteForms, paragraphs } });
  sendForms({ city: "Hue", other: 1 });
  sendStatus("FINISHED");
  await settle();
  expect(calls(SAVE)).toHaveLength(1);
});

it("takes the old value of another client after the run ended", async () => {
  const { field } = await saveDuringRun();
  sendStatus("FINISHED");
  sendForms({ city: "Hue", other: 1 });
  await settle();
  expect(field("city").value).toBe("Hue");
  expect(calls(SAVE)).toHaveLength(1);
});

it.each(["Da N", "Hue"])("keeps the edit %s when the end of the run puts the old value back", async (edit) => {
  const { field, type } = await saveDuringRun();
  type("city", edit);
  sendForms({ city: "Hue", other: 1 });
  sendStatus("FINISHED");
  await settle();
  expect(field("city").value).toBe(edit);
  expect(calls(SAVE)).toHaveLength(1);
});

it("tries only one time to save a value again, and keeps it in the field when the save fails", async () => {
  const { field } = await saveDuringRun(() => null, () => { throw new Error("offline"); });
  sendForms({ city: "Hue", other: 1 });
  sendStatus("FINISHED");
  await waitFor(() => expect(calls(SAVE)).toHaveLength(2));
  await settle();
  expect(field("city").value).toBe("Hanoi");
  expect(calls(SAVE)).toHaveLength(2);
});

const starts: [string, string, (ui: Awaited<ReturnType<typeof openNote>>) => void][] = [
  ["one cell", RUN, ui => fireEvent.click(ui.getByLabelText("Run cell 1"))],
  ["selected cells", RUN, ui => {
    fireEvent.click(ui.getByLabelText("Select cell 1 for execution"));
    fireEvent.click(ui.getByText("Run selected (1)"));
  }],
  ["all cells", RUN_ALL, () => fireEvent.click(document.querySelector(".run-all")!)],
];

it.each(starts)("saves a changed value before the run of %s", async (_name, method, start) => {
  const save = deferred();
  const ui = await openNote({}, { [SAVE]: () => save.promise });
  ui.type("city", "Hue");
  start(ui);
  await waitFor(() => expect(savedParams()).toEqual([{ city: "Hue" }]));
  await settle();
  expect(calls(method)).toHaveLength(0);
  save.resolve(null);
  await waitFor(() => expect(calls(method)).toHaveLength(1));
});

it.each(starts)("does not start the run of %s when the save fails, and keeps the typed value", async (_name, method, start) => {
  const ui = await openNote({}, { [SAVE]: () => { throw new Error("offline"); } });
  ui.type("city", "Hue");
  start(ui);
  await waitFor(() => expect(messages().at(-1)?.text).toContain("The values for all cells were not saved."));
  await settle();
  expect(calls(method)).toHaveLength(0);
  expect(ui.field("city").value).toBe("Hue");
});

it("makes the fields read-only when there is no live connection", async () => {
  const { field, findByText, queryByText } = await openNote();
  expect(queryByText(HINT)).toBeNull();
  send("CLOSED", {});
  await findByText(HINT);
  expect(field("city").readOnly).toBe(true);
  expect(field("Day").disabled).toBe(true);
});

it("discards the unsaved values without a live connection, so a run starts again", async () => {
  const { field, type, findByText, getByLabelText, queryByText } = await openNote();
  type("city", "Hue");
  expect(queryByText(DISCARD)).toBeNull();
  send("CLOSED", {});
  fireEvent.click(await findByText(DISCARD));
  expect(field("city").value).toBe("Hanoi");
  expect(queryByText(DISCARD)).toBeNull();
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(calls(RUN)).toHaveLength(1));
});

it("tells a screen reader that the live connection is closed", async () => {
  const { container } = await openNote();
  const status = container.querySelector(".note-forms [role=status]");
  expect(status?.textContent).toBe("");
  send("CLOSED", {});
  await waitFor(() => expect(status?.textContent).toBe(HINT));
});

it("starts no run of the selected cell for Shift+Enter in the row", async () => {
  const { field, container } = await openNote();
  fireEvent.keyDown(field("city"), { key: "Enter", shiftKey: true });
  await settle();
  expect(calls(RUN)).toHaveLength(0);
  fireEvent.keyDown(container.querySelector(".pblock")!, { key: "Enter", shiftKey: true });
  await waitFor(() => expect(calls(RUN)).toHaveLength(1));
});

it("opens the search of the notebook from the row", async () => {
  const { field, findByLabelText } = await openNote();
  fireEvent.keyDown(field("city"), { code: "KeyF", key: "f", metaKey: true, shiftKey: true });
  await findByLabelText("Search notebook");
});

it("starts no run for Shift+Enter during a text composition", async () => {
  const { container } = await openNote();
  fireEvent.keyDown(container.querySelector(".pblock")!, { key: "Enter", shiftKey: true, isComposing: true });
  await settle();
  expect(calls(RUN)).toHaveLength(0);
});

it("shows the change of another client, but keeps a value that the user edits", async () => {
  const { field, type } = await openNote();
  sendForms({ city: "Hue" });
  await waitFor(() => expect(field("city").value).toBe("Hue"));
  type("city", "Da N");
  sendForms({ city: "Saigon", day: 2 });
  await waitFor(() => expect(field<HTMLSelectElement>("Day").selectedOptions[0].text).toBe("Tuesday"));
  expect(field("city").value).toBe("Da N");
});

it.each([
  ["$${password:pw}", "password"],
  ['z.notePassword("pw")', "password"],
  ['z.password("pw")', "password"],
  ["z.notePassword(name)", "password"],
  ["z.password(name) + z.noteInput(pw)", "password"],
  ['z.notePassword(name) + z.noteInput("pw")', "text"],
  ['z.noteTextbox("pw", "x")', "text"],
  ["$${pw=x}", "text"],
  ['z.input("pw")', "password"],
  ["echo ${pw}", "password"],
  ['os.environ["pw"]', "password"],
  ['z.noteInput("city")', "password"],
  ["%md nothing", "password"],
])("shows the note form of the code %s as a %s field", async (text, type) => {
  const { field } = await openNote({ noteForms: { pw }, paragraphs: [{ id: "a", text }] });
  expect(field("pw").type).toBe(type);
});

it("shows a note form with options as a list, also when its type is Password", async () => {
  const { field } = await openNote({ noteForms: { day: { ...day, type: "Password" } } });
  expect(field("Day").tagName).toBe("SELECT");
});

it("keeps a known password masked after an edit of the code", async () => {
  const { field, findByText } = await openNote({ noteForms: { pw }, paragraphs: [{ id: "a", text: "$${password:pw}" }] });
  send("PARAGRAPH", { paragraph: { id: "a", text: "$${pw=x}", status: "FINISHED", results: { msg: [{ type: "TEXT", data: "new output" }] } } });
  await findByText("new output");
  expect(field("pw").type).toBe("password");
});
