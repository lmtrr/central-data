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
  expect(row.textContent).toContain(LABEL);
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
  ["z.password(name) + z.noteInput(pw)", "text"],
  ['z.notePassword(name) + z.noteInput("pw")', "text"],
  ["$${pw=x}", "text"],
  ["%md nothing", "password"],
])("shows the note form of the code %s as a %s field", async (text, type) => {
  const { field } = await openNote({ noteForms: { pw }, paragraphs: [{ id: "a", text }] });
  expect(field("pw").type).toBe(type);
});

it("keeps a known password masked after an edit of the code", async () => {
  const { field, findByText } = await openNote({ noteForms: { pw }, paragraphs: [{ id: "a", text: "$${password:pw}" }] });
  send("PARAGRAPH", { paragraph: { id: "a", text: "$${pw=x}", status: "FINISHED", results: { msg: [{ type: "TEXT", data: "new output" }] } } });
  await findByText("new output");
  expect(field("pw").type).toBe("password");
});
