// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { headerActions } from "../../breadcrumb";
import type { Connection } from "../../connections/types";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { messages } from "../../status";
import { setState } from "../../store";
import type { ZeppelinParagraph } from "../../zeppelin/types";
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

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const QUEUE_READ_TIMEOUT_MS = 4500;
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

const who = { name: "who", displayName: "who", defaultValue: "world", hidden: false };
const day = { name: "day", displayName: "Day", defaultValue: 1, hidden: false,
  options: [{ value: 1 }, { value: 2, displayName: "Tuesday" }] };
const checks = { name: "c", displayName: "c", defaultValue: ["a"], hidden: false, options: [{ value: "a" }, { value: "b" }] };
const pw = { name: "pw", displayName: "pw", defaultValue: "", hidden: false };
const TEXT = "%md ${who=world} ${day(Day)=1,1|2(Tuesday)} ${checkbox:c=a,a|b} ${password:pw=x}";
const forms = { who, day, c: checks, pw };

function formCell(change: Partial<ZeppelinParagraph> = {}): ZeppelinParagraph {
  return { id: "a", text: TEXT, status: "FINISHED", settings: { params: {}, forms }, ...change };
}

const emit = (paragraph: ZeppelinParagraph) => dispatchSidecarNotification({
  method: "zeppelin.live.event", params: { sessionId: "live", op: "PARAGRAPH", data: { paragraph } },
});
const calls = (method: string) => api.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const runs = () => calls("zeppelin.paragraph.run");

async function openNote(cells = [formCell()], replies: Record<string, () => unknown> = {}) {
  api.mockImplementation(async (method) => {
    if (replies[method]) return replies[method]();
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: cells };
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    return null;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await ui.findByLabelText("Run cell 1");
  await settle();
  const field = <T extends HTMLElement = HTMLInputElement>(label: string) => ui.getByLabelText<T>(label);
  return { ...ui, field,
    type: (label: string, value: string) => fireEvent.input(field(label), { target: { value } }),
    choose: (label: string, option: string) => {
      const select = field<HTMLSelectElement>(label);
      select.selectedIndex = [...select.options].findIndex(o => o.text === option);
      fireEvent.change(select);
    },
    chosen: (label: string) => field<HTMLSelectElement>(label).selectedOptions[0]?.text,
  };
}

it("shows a field for each form that is not hidden", async () => {
  const secret = { ...who, name: "secret", displayName: "secret", hidden: true };
  const { field, chosen, queryByLabelText } = await openNote([formCell({ settings: { params: {}, forms: { ...forms, secret } } })]);
  expect(field("who")).toMatchObject({ type: "text", value: "world" });
  expect(chosen("Day")).toBe("1");
  expect(field("a").checked).toBe(true);
  expect(field("b").checked).toBe(false);
  expect(field("pw").type).toBe("password");
  expect(queryByLabelText("secret")).toBeNull();
});

it("uses the type of a form when the server gives it", async () => {
  const typed = {
    who: { ...who, type: "Password" },
    pw: { ...pw, type: "TextBox" },
    c: { ...checks, type: "CheckBox", defaultValue: null },
  };
  const { field } = await openNote([formCell({ settings: { params: {}, forms: typed } })]);
  expect(field("who").type).toBe("password");
  expect(field("pw").type).toBe("text");
  expect(field("a").type).toBe("checkbox");
});

it("shows no form area when all forms are hidden", async () => {
  const { container } = await openNote([formCell({ settings: { params: {}, forms: { who: { ...who, hidden: true } } } })]);
  expect(container.querySelector(".cell-forms")).toBeNull();
});

it("shows the saved values before the default values", async () => {
  const { field, chosen } = await openNote([formCell({ settings: { params: { who: "Tri", day: 2, c: ["b"] }, forms } })]);
  expect(field("who").value).toBe("Tri");
  expect(chosen("Day")).toBe("Tuesday");
  expect([field("a").checked, field("b").checked]).toEqual([false, true]);
});

it("shows no option when the saved value is not an option", async () => {
  const { chosen } = await openNote([formCell({ settings: { params: { day: 9 }, forms } })]);
  expect(chosen("Day")).toBe("");
});

it("keeps the fields when the code and the output are hidden, but not in a collapsed cell", async () => {
  const { container, getByText, getByTitle, queryByLabelText, field } = await openNote();
  for (const item of ["Hide Code", "Hide Result"]) {
    fireEvent.click(container.querySelector(".para-menu-btn")!);
    fireEvent.click(getByText(item));
  }
  expect(field("who").value).toBe("world");
  fireEvent.click(getByTitle("Collapse"));
  await waitFor(() => expect(queryByLabelText("who")).toBeNull());
});

it("runs the cell with the saved and the changed values when the user presses Enter", async () => {
  const { type, field } = await openNote([formCell({ settings: { params: { day: 2 }, forms } })]);
  type("who", "Tri");
  fireEvent.keyDown(field("who"), { key: "Enter" });
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ who: "Tri", day: 2 });
});

it("runs the cell when the user changes a selection, and keeps the type of the value", async () => {
  const { choose } = await openNote();
  choose("Day", "Tuesday");
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ day: 2 });
});

it("runs the cell when the user changes a checkbox", async () => {
  const { field } = await openNote();
  fireEvent.click(field("b"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ c: ["a", "b"] });
});

it("waits for a run command when the cell does not run on a selection change", async () => {
  const { choose, getByLabelText } = await openNote([formCell({ config: { runOnSelectionChange: false } })]);
  choose("Day", "Tuesday");
  await settle();
  expect(runs()).toHaveLength(0);
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ day: 2 });
});

it("runs the cell of the focused field with Shift+Enter", async () => {
  const { type, field } = await openNote([{ id: "b", text: "b" }, formCell()]);
  field("who").focus();
  type("who", "Tri");
  fireEvent.keyDown(field("who"), { key: "Enter", shiftKey: true });
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0]).toMatchObject({ paragraphId: "a", params: { who: "Tri" } });
});

it("sends the changed values of a cell in a queue", async () => {
  const { type, getByLabelText, getByText } = await openNote();
  type("who", "Tri");
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  fireEvent.click(getByText("Run selected (1)"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ who: "Tri" });
});

it("sends no values when the user typed the saved value again", async () => {
  const { type, getByLabelText } = await openNote();
  type("who", "Tri");
  type("who", "world");
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0]).not.toHaveProperty("params");
});

it("uses the values of an accepted run as the saved values", async () => {
  const { type, field, getByLabelText } = await openNote();
  type("who", "Tri");
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  await settle();
  expect(field("who").value).toBe("Tri");
  emit(formCell({ settings: { params: { who: "Tri" }, forms } }));
  await waitFor(() => expect(field("who").readOnly).toBe(false));
  emit(formCell({ settings: { params: { who: "other" }, forms } }));
  await waitFor(() => expect(field("who").value).toBe("other"));
});

it("keeps the changed values when the run does not start", async () => {
  let answer = (): unknown => { throw new Error("offline"); };
  const { type, field, getByLabelText } = await openNote([formCell()], { "zeppelin.paragraph.run": () => answer() });
  type("who", "Tri");
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  await waitFor(() => expect(field("who").readOnly).toBe(false));
  expect(field("who").value).toBe("Tri");
  answer = () => null;
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(2));
  expect(runs()[1].params).toEqual({ who: "Tri" });
});

it("keeps the field and its text when a server event arrives while the user types", async () => {
  const { type, field, findByText } = await openNote();
  const input = field("who");
  input.focus();
  type("who", "Tr");
  emit(formCell({ settings: { params: { who: "other" }, forms: structuredClone(forms) },
    results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "new output" }] } }));
  await findByText("new output");
  expect(field("who")).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Tr");
});

it("sends the saved value but not the unsaved edit of a form that disappeared", async () => {
  const { type, queryByLabelText, getByLabelText } = await openNote();
  type("who", "Tri");
  type("pw", "secret");
  emit(formCell({ settings: { params: { who: "x" }, forms: { pw } } }));
  await waitFor(() => expect(queryByLabelText("who")).toBeNull());
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ who: "x", pw: "secret" });
});

it.each(["PENDING", "RUNNING"])("locks the fields of a cell with the status %s", async status => {
  const { field, getByLabelText } = await openNote();
  emit(formCell({ status }));
  await waitFor(() => expect(getByLabelText("Cancel cell 1")).toBeTruthy());
  for (const label of ["who", "pw"]) expect(field(label)).toMatchObject({ readOnly: true, disabled: false });
  for (const label of ["Day", "a"]) expect(field(label).disabled).toBe(true);
});

it("does not start Run all with the old values of a cell with changed values", async () => {
  const { type } = await openNote([{ id: "b", text: "b" }, formCell()]);
  type("who", "Tri");
  fireEvent.click(document.querySelector(".run-all")!);
  await waitFor(() => expect(messages().at(-1)?.text).toBe(
    "Run all did not start. Cell 2 has changed form values. Run this cell first, or set the old values again."));
  expect(calls("zeppelin.note.runAll")).toHaveLength(0);
});

it("starts Run all when only a disabled cell has changed values", async () => {
  const { type } = await openNote([{ id: "b", text: "b" }, formCell({ config: { enabled: false } })]);
  type("who", "Tri");
  fireEvent.click(document.querySelector(".run-all")!);
  await waitFor(() => expect(calls("zeppelin.note.runAll")).toHaveLength(1));
});

it("shows the forms that a run in a queue makes when no live event arrives", async () => {
  const before = { id: "a", text: TEXT, status: "READY" };
  const after = formCell({ dateStarted: "Dec 23, 2026, 2:03:54 PM", dateFinished: "Dec 23, 2026, 2:03:55 PM" });
  const { findByLabelText, getByLabelText, getByText } = await openNote([before], {
    "zeppelin.paragraph.get": () => runs().length ? after : before,
  });
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  fireEvent.click(getByText("Run selected (1)"));
  expect(await findByLabelText("who", undefined, { timeout: QUEUE_READ_TIMEOUT_MS })).toBeTruthy();
});

it("sends no values when the user typed the text of a saved number", async () => {
  const { type, getByLabelText } = await openNote([formCell({ settings: { params: { who: 5 }, forms } })]);
  type("who", "6");
  type("who", "5");
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0]).not.toHaveProperty("params");
});

it.each([
  ['z.password("pw")', "password"],
  ["z . password ( 'pw' )", "password"],
  ['z.password(name = "pw")', "password"],
  ['z.password("other")', "text"],
  ["z.password(pw)", "password"],
  ['z.password(pw) + z.input("pw")', "text"],
  ["${pw=x} z.password(other)", "text"],
  ['spark.table("t").select("id")', "password"],
  ['tokenize("pw_x")', "password"],
])("shows the form of the code %s as a %s field", async (text, type) => {
  const { field } = await openNote([formCell({ text, settings: { params: {}, forms: { pw } } })]);
  expect(field("pw").type).toBe(type);
});

const saved = { params: { pw: "secret" }, forms: { pw } };

it("keeps a password field when its template leaves the text, also after the cell was collapsed", async () => {
  const { field, getByTitle, getByLabelText, queryByLabelText } = await openNote([formCell({ settings: saved })]);
  expect(field("pw").type).toBe("password");
  emit(formCell({ text: "%md nothing", settings: saved }));
  await settle();
  expect(field("pw").type).toBe("password");
  fireEvent.click(getByTitle("Collapse"));
  await waitFor(() => expect(queryByLabelText("pw")).toBeNull());
  fireEvent.click(getByLabelText("Expand cell 1"));
  await waitFor(() => expect(field("pw").type).toBe("password"));
});

it("shows a password field when only the text of the server has its template", async () => {
  const draft = { title: "", text: "%md nothing", base: { title: "", text: TEXT } };
  localStorage.setItem(`zeppelin.draft:${JSON.stringify(["local", "n", "a"])}`, JSON.stringify(draft));
  const { field } = await openNote([formCell({ settings: saved })]);
  expect(field("pw").type).toBe("password");
});

it.each(["Day", "a"])("gives the focus back to the field %s after a run, but does not take it from another field", async label => {
  const { field, getByLabelText } = await openNote([formCell(), { id: "b", text: "b" }]);
  const other = getByLabelText("Run cell 2");
  const lock = async () => {
    emit(formCell({ status: "RUNNING" }));
    await waitFor(() => expect(field(label).disabled).toBe(true));
    // A browser drops the focus of a disabled field, but jsdom keeps it.
    other.focus();
    other.blur();
  };
  const unlock = async () => {
    emit(formCell());
    await waitFor(() => expect(field(label).disabled).toBe(false));
  };
  field(label).focus();
  await lock();
  await unlock();
  expect(document.activeElement).toBe(field(label));
  await lock();
  other.focus();
  await unlock();
  expect(document.activeElement).toBe(other);
});

it("hides the value of a form that the code cannot make, because it can be an old password", async () => {
  const old = { ...pw, defaultValue: "secret" };
  const cell = (text: string) => formCell({ text, settings: { params: { pw: "secret" }, forms: { who, pw: old } } });
  const { field } = await openNote([cell("%md ${who=world}")]);
  expect(field("pw").type).toBe("password");
  expect(field("who").type).toBe("text");
  // The code can make the name of a form when it runs.
  emit(cell('z.input("p" + "w")'));
  await waitFor(() => expect(field("pw").type).toBe("text"));
});

it("sends each saved value with a changed one, because a run replaces all values and a helper function can use them", async () => {
  const { type, getByLabelText } = await openNote([
    formCell({ text: "%md ${who=world}", settings: { params: { city: "Hue" }, forms: { who } } }),
  ]);
  type("who", "Tri");
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs()).toHaveLength(1));
  expect(runs()[0].params).toEqual({ who: "Tri", city: "Hue" });
});
