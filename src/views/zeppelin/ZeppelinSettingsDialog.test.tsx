// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import { resolveDialog } from "../../dialogs";
import type { Connection } from "../../connections/types";
import type { InterpreterGroup } from "../../zeppelin/interpreters";
import type { ServerRepository } from "../../zeppelin/repositories";
import type { ZeppelinInterpreterSetting } from "../../zeppelin/types";
import { clearMessages, messages } from "../../status";
import ZeppelinSettingsDialog from "./ZeppelinSettingsDialog";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: call }));

const conn: Connection = { id: "z", name: "z", type: "zeppelin", url: "http://z", authType: "none" };
const setting = (id: string): ZeppelinInterpreterSetting => ({
  id, name: id, group: "spark",
  properties: { "spark.master": { name: "spark.master", value: "local", type: "string" } },
  dependencies: [{ groupArtifactVersion: "a:b:1", exclusions: [] }],
  option: {}, interpreterGroup: [],
});

let failing = "";
let repositories: ServerRepository[] = [];
let spark = setting("spark");

beforeEach(() => {
  failing = "";
  repositories = [];
  spark = setting("spark");
  call.mockReset().mockImplementation(async (method: string) => {
    if (method === failing) throw new Error("refused");
    if (method === "zeppelin.interpreters") return [spark];
    if (method === "zeppelin.interpreter.groups") return { md: { ...setting("md"), group: "md" } };
    if (method === "zeppelin.repository.list") return repositories;
    if (method === "zeppelin.version") return { version: "0.12.0" };
    if (method === "zeppelin.interpreter.setting.create") return { ...setting("server-id"), name: "extra" };
    return null;
  });
});
afterEach(() => { cleanup(); resolveDialog(null); });

const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

async function open(tab: string, groups: InterpreterGroup[] | null = null) {
  const close = vi.fn();
  render(() => <><ZeppelinSettingsDialog conn={conn} note={null} noteId="n" groups={groups} onClose={close} /><DialogHost /></>);
  fireEvent.click(screen.getByText(tab));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(4));
  return close;
}

function saveWithRestart() {
  fireEvent.click(screen.getByText("Save"));
  const yes = screen.queryByText("Save and restart");
  if (yes) fireEvent.click(yes);
}

async function answer(text: string) {
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: text } });
  fireEvent.click(dialog.querySelector("button.primary")!);
}

it("keeps the focus in a property and in a dependency while the user types", async () => {
  await open("Interpreter settings");
  for (const text of ["local", "a:b:1"]) {
    const input = await screen.findByDisplayValue(text) as HTMLInputElement;
    input.focus();
    fireEvent.input(input, { target: { value: `${text}2` } });
    expect(input.isConnected).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(`${text}2`);
  }
});

it("adds a property with the name that the user gives", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByTitle("Add property"));
  await answer("spark.executor.cores");
  await screen.findByText("spark.executor.cores");
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1));
  expect(calls("zeppelin.interpreter.setting.update")[0].setting.properties).toHaveProperty(["spark.executor.cores"]);
});

describe("on Zeppelin 0.7", () => {
  const option = { perNote: "shared", setPermission: true, users: ["ann"] };
  const old = { ...setting("2ABC"), name: "spark", properties: { "spark.master": "local" }, option };
  const oldGroup = { id: "2RANDOM", name: "md", properties: { parser: { defaultValue: "pegdown" } }, interpreterGroup: [] };

  beforeEach(() => {
    const answer = call.getMockImplementation()!;
    call.mockImplementation(async (method: string, ...rest) => {
      if (method === "zeppelin.interpreters") return [old];
      if (method === "zeppelin.interpreter.groups") return { md: oldGroup };
      return answer(method, ...rest);
    });
  });

  it("shows and saves the properties and the owners in the form of the server", async () => {
    await open("Interpreter settings");
    fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
    screen.getByDisplayValue("ann");
    saveWithRestart();
    await waitFor(() => expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1));
    const { setting: sent } = calls("zeppelin.interpreter.setting.update")[0];
    expect(sent).toMatchObject({ properties: { "spark.master": "yarn" }, option });
    expect(sent.option).not.toHaveProperty("owners");
  });

  it("creates a setting in the group that the user chose", async () => {
    await open("Interpreter settings");
    await screen.findByDisplayValue("local");
    fireEvent.click(screen.getByTitle("Add"));
    fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
    fireEvent.click(screen.getByText("Add"));
    saveWithRestart();
    await waitFor(() => expect(calls("zeppelin.interpreter.setting.create")).toHaveLength(1));
    expect(calls("zeppelin.interpreter.setting.create")[0].setting).toMatchObject({ group: "md", properties: { parser: "pegdown" } });
  });
});

it("does not replace a repository of the server when the user adds one", async () => {
  repositories = [{ id: "repo-0", url: "http://keep" }];
  await open("Repository settings");
  await waitFor(() => expect(document.querySelectorAll(".zs-item")).toHaveLength(1));
  fireEvent.click(screen.getByTitle("Add"));
  await answer("mirror");
  await waitFor(() => expect(document.querySelectorAll(".zs-item")).toHaveLength(2));
  fireEvent.input(screen.getByLabelText("URL"), { target: { value: "http://mirror" } });
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.repository.add")).toHaveLength(1));
  expect(calls("zeppelin.repository.add")[0].repository.id).toBe("mirror");
  expect(calls("zeppelin.repository.delete")).toHaveLength(0);
});

it("applies only the failed changes again", async () => {
  failing = "zeppelin.interpreter.setting.update";
  const close = await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  saveWithRestart();
  await screen.findByText(/refused/);
  failing = "";
  saveWithRestart();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.interpreter.setting.create")).toHaveLength(1);
  expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(2);
});

it("lets the user type a comma in the exclusions", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("a:b:1");
  const input = screen.getByTitle("Remove dependency").closest("tr")!.querySelectorAll("input")[1];
  for (const text of ["a", "a,", "a,b"]) {
    fireEvent.input(input, { target: { value: text } });
    expect(input.value).toBe(text);
  }
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1));
  expect(calls("zeppelin.interpreter.setting.update")[0].setting.dependencies[0].exclusions).toEqual(["a", "b"]);
});

it("shows the values of the setting that the user selects", async () => {
  const other = setting("other");
  other.properties = { "spark.master": { name: "spark.master", value: "true", type: "checkbox" } };
  other.dependencies = [{ groupArtifactVersion: "c:d:2", exclusions: ["x"] }];
  const server = call.getMockImplementation()!;
  call.mockImplementation(async (method: string) => (method === "zeppelin.interpreters" ? [setting("spark"), other] : server(method)));
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByText("other"));
  expect(screen.queryByDisplayValue("local")).toBeNull();
  expect(document.querySelector<HTMLInputElement>(".zs-props input")).toMatchObject({ type: "checkbox", checked: true });
  expect(screen.getByDisplayValue("c:d:2")).toBeTruthy();
  expect(screen.getByDisplayValue("x")).toBeTruthy();
});

it("refuses an empty property name and one that exists already, and keeps the value", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByTitle("Add property"));
  await answer("");
  expect(screen.getByRole("alert").textContent).toBe("Enter a name.");
  await answer(" spark.master ");
  expect(screen.getByRole("alert").textContent).toBe('"spark.master" already exists.');
  expect(screen.getByDisplayValue("local")).toBeTruthy();
});

it("does not create a setting twice when the reply has no id", async () => {
  const server = call.getMockImplementation()!;
  call.mockImplementation(async (method: string) => (method === "zeppelin.interpreter.setting.create" ? null : server(method)));
  failing = "zeppelin.interpreter.setting.update";
  const close = await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  saveWithRestart();
  await screen.findByText(/refused/);
  failing = "";
  saveWithRestart();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.interpreter.setting.create")).toHaveLength(1);
});

it("sends a changed repository again after the server refused it, and never removes it", async () => {
  repositories = [{ id: "central", url: "http://old" }];
  failing = "zeppelin.repository.add";
  const close = await open("Repository settings");
  fireEvent.input(await screen.findByDisplayValue("http://old"), { target: { value: "http://new" } });
  saveWithRestart();
  await screen.findByText(/refused/);
  failing = "";
  saveWithRestart();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.repository.delete")).toEqual([]);
  expect(calls("zeppelin.repository.add").map((p) => p.repository.url)).toEqual(["http://new", "http://new"]);
});

it("shows the login and the proxy of a repository, asks for the passwords, and sends the form that Zeppelin reads", async () => {
  const login = (name: string) => ({ authentications: [{ key: "username", value: name }, { key: "password", value: ["\uc8cd"], secretHash: 1 }] });
  repositories = [{
    id: "mirror", url: "http://old", authentication: login("me"),
    proxy: { type: "", host: "px", port: 3128, auth: login("proxy-me") },
  }];
  const close = await open("Repository settings");
  fireEvent.input(await screen.findByDisplayValue("http://old"), { target: { value: "http://new" } });
  fireEvent.click(screen.getByText(/Proxy settings/));
  for (const shown of ["me", "px", "3128", "proxy-me"]) expect(screen.getByDisplayValue(shown)).toBeTruthy();
  saveWithRestart();
  await screen.findByText(/Enter the password for the user name\./);
  await screen.findByText(/Enter the password of the proxy\./);
  expect(calls("zeppelin.repository.add")).toEqual([]);
  const [password, proxyPassword] = screen.getAllByLabelText("Password");
  fireEvent.input(password, { target: { value: "pw" } });
  fireEvent.input(proxyPassword, { target: { value: "proxy-pw" } });
  saveWithRestart();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.repository.add")[0].repository).toEqual({
    id: "mirror", url: "http://new", username: "me", password: "pw",
    proxyProtocol: "HTTP", proxyHost: "px", proxyPort: 3128, proxyLogin: "proxy-me", proxyPassword: "proxy-pw",
  });
});

it("shows an error and sends nothing for a repository without a URL or with a part of a proxy", async () => {
  repositories = [{ id: "central", url: "http://old" }];
  await open("Repository settings");
  fireEvent.input(await screen.findByDisplayValue("http://old"), { target: { value: " " } });
  fireEvent.click(screen.getByText(/Proxy settings/));
  fireEvent.input(screen.getByLabelText("Port"), { target: { value: "70000" } });
  saveWithRestart();
  await screen.findByText(/Enter the URL of the repository\./);
  await screen.findByText(/Enter the host of the proxy\./);
  await screen.findByText(/Use a port from 1 to 65535\./);
  expect(calls("zeppelin.repository.add")).toEqual([]);
});

it("removes a repository after a confirmation, and focuses the title when the list is empty", async () => {
  repositories = [{ id: "central", url: "http://old" }];
  const close = await open("Repository settings");
  await screen.findByDisplayValue("http://old");
  fireEvent.click(screen.getByTitle("Remove"));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Remove"));
  await waitFor(() => expect(screen.queryByDisplayValue("http://old")).toBeNull());
  expect(document.activeElement?.textContent).toMatch(/settings/i);
  saveWithRestart();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.repository.delete")).toMatchObject([{ repositoryId: "central" }]);
});

it("lets the user type a comma in the owners", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByLabelText("Set permission"));
  const input = screen.getByPlaceholderText<HTMLInputElement>("Owners, separated by commas");
  for (const text of ["ann", "ann,", "ann, bob"]) {
    fireEvent.input(input, { target: { value: text } });
    expect(input.value).toBe(text);
  }
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1));
  expect(calls("zeppelin.interpreter.setting.update")[0].setting.option.owners).toEqual(["ann", "bob"]);
});

it("changes a created setting by its server id when the reply has no id", async () => {
  const server = call.getMockImplementation()!;
  let created = false;
  call.mockImplementation(async (method: string) => {
    if (method === "zeppelin.interpreter.setting.create") { created = true; return null; }
    if (method === "zeppelin.interpreters" && created) return [setting("spark"), { ...setting("server-id"), name: "extra" }];
    return server(method);
  });
  failing = "zeppelin.interpreter.setting.update";
  await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  saveWithRestart();
  await screen.findByText(/refused/);
  failing = "";
  fireEvent.input(screen.getByDisplayValue("a:b:1"), { target: { value: "a:b:2" } });
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.interpreter.setting.update").map((p) => p.settingId)).toContain("server-id"));
});

it("asks before a refresh or Escape removes changes that are not saved", async () => {
  const close = await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
  const actions = [
    () => fireEvent.click(screen.getByTitle("Refresh")),
    () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
  ];
  for (const act of actions) {
    act();
    const question = await screen.findByRole("alertdialog");
    fireEvent.keyDown(question, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  }
  expect(screen.getByDisplayValue("yarn")).toBeTruthy();
  expect(calls("zeppelin.interpreters")).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();
});

it("shows the loading, and an error with a retry, in the dialog", async () => {
  failing = "zeppelin.interpreters";
  const opened = open("Interpreter settings");
  screen.getByText("Loading…");
  await opened;
  await screen.findByText(/refused/);
  expect(screen.queryByText("Loading…")).toBeNull();
  failing = "";
  screen.getByText("Retry").focus();
  fireEvent.click(screen.getByText("Retry"));
  expect(document.activeElement?.className).toBe("modal-title");
  await screen.findByDisplayValue("local");
  expect(screen.queryByText(/refused/)).toBeNull();
});

it("shows and restarts the live interpreters when the server refuses the settings", async () => {
  failing = "zeppelin.interpreters";
  await open("Interpreter bindings", [{ id: "2ABC", name: "hive", interpreters: ["sql"] }]);
  fireEvent.click(screen.getByRole("tab", { name: "Interpreter settings" }));
  await screen.findByText(/refused/);
  fireEvent.click(screen.getByRole("tab", { name: "Interpreter bindings" }));
  expect(screen.queryByText(/refused/)).toBeNull();
  screen.getByText("%sql");
  fireEvent.click(screen.getByTitle("Restart hive for this note"));
  await waitFor(() => expect(calls("zeppelin.interpreter.restart")).toMatchObject([{ settingId: "2ABC", noteId: "n" }]));
});

it("shows the live interpreters while the settings load", async () => {
  call.mockImplementation(() => new Promise(() => {}));
  await open("Interpreter bindings", [{ id: "2ABC", name: "hive", interpreters: ["sql"] }]);
  screen.getByText("%sql");
  expect(screen.queryByText("Loading…")).toBeNull();
});

it("does not repeat the load error in the status bar", async () => {
  clearMessages();
  failing = "zeppelin.interpreters";
  await open("Interpreter settings");
  await screen.findByText(/refused/);
  expect(messages()).toEqual([]);
});

it("shows a text in the empty tables and lists", async () => {
  const server = call.getMockImplementation()!;
  call.mockImplementation(async (method: string) => (method === "zeppelin.interpreters" ? [] : server(method)));
  await open("Interpreter bindings");
  await screen.findByText("No interpreters");
  for (const [tab, text] of [["Dependencies", "No dependencies"], ["Interpreter settings", "No settings"], ["Repository settings", "No repositories"]]) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    screen.getByText(text);
  }
});

it("gives the first focus to the title, and the first Tab goes to the tabs", async () => {
  await open("Interpreter bindings");
  expect(document.activeElement?.textContent).toContain("Zeppelin settings");
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Interpreter bindings" }));
});

it("shows and changes a checkbox property that the server gives as a JSON boolean", async () => {
  const spark = setting("spark");
  spark.properties = { hive: { name: "hive", value: true, type: "checkbox" } };
  const server = call.getMockImplementation()!;
  call.mockImplementation(async (method: string) => (method === "zeppelin.interpreters" ? [spark] : server(method)));
  await open("Interpreter settings");
  await screen.findByText("hive");
  const box = document.querySelector<HTMLInputElement>(".zs-props input")!;
  expect(box.checked).toBe(true);
  fireEvent.click(box);
  saveWithRestart();
  await waitFor(() => expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1));
  expect(calls("zeppelin.interpreter.setting.update")[0].setting.properties.hive.value).toBe(false);
});

it("does not restart a setting that is not on the server", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  expect(screen.getByTitle("Restart")).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  expect(screen.getByTitle("Save the setting before a restart")).toHaveProperty("disabled", true);
});

it("adds a setting with Enter, and refuses an empty name and a used name", async () => {
  clearMessages();
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByTitle("Add"));
  const name = screen.getByPlaceholderText("Setting name");
  expect(document.activeElement).toBe(name);
  expect(screen.getByText("Add")).toHaveProperty("disabled", true);
  fireEvent.input(name, { target: { value: "spark" } });
  fireEvent.submit(name.closest("form")!);
  expect(messages().some((m) => m.text.includes('"spark" already exists.'))).toBe(true);
  expect(document.querySelectorAll(".zs-item")).toHaveLength(1);
  fireEvent.input(name, { target: { value: "extra" } });
  fireEvent.submit(name.closest("form")!);
  expect(document.querySelectorAll(".zs-item")).toHaveLength(2);
  expect(screen.queryByPlaceholderText("Setting name")).toBeNull();
});

it("does not offer a save until the settings load", async () => {
  failing = "zeppelin.repository.list";
  await open("Interpreter settings");
  const save = () => screen.getByText<HTMLButtonElement>("Save");
  const retry = await screen.findByText("Retry");
  expect(save().disabled).toBe(true);
  failing = "";
  fireEvent.click(retry);
  await waitFor(() => expect(save().disabled).toBe(false));
});

it("asks before a changed interpreter restarts, and sends nothing without a yes", async () => {
  const close = await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("local"), { target: { value: "yarn" } });
  fireEvent.click(screen.getByText("Save"));
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain('Restart the interpreter "spark"?');
  fireEvent.keyDown(question, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(calls("zeppelin.interpreter.setting.update")).toEqual([]);
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(await screen.findByText("Save and restart"));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(calls("zeppelin.interpreter.setting.update")).toHaveLength(1);
});

it("shows an error and sends nothing for an existing process without a host or with a port that is out of range", async () => {
  await open("Interpreter settings");
  fireEvent.click(await screen.findByLabelText("Connect to an existing process"));
  fireEvent.input(screen.getByLabelText("Port"), { target: { value: "70000" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Cannot save the interpreter "spark": Enter the host of the process\./);
  await screen.findByText(/Cannot save the interpreter "spark": Use a port from 1 to 65535\./);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls("zeppelin.interpreter.setting.update")).toEqual([]);
});

it("shows an error and sends nothing for a permission without an owner, which would block all users", async () => {
  await open("Interpreter settings");
  fireEvent.click(await screen.findByLabelText("Set permission"));
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Cannot save the interpreter "spark": Add at least one owner/);
  expect(calls("zeppelin.interpreter.setting.update")).toEqual([]);
});

it("tells that running cells stop, and keeps the focus in the dialog, when the user removes the last setting", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  const remove = screen.getByTitle<HTMLButtonElement>("Remove");
  remove.focus();
  fireEvent.click(remove);
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("Its running cells stop");
  fireEvent.click(question.querySelector("button.danger, button.primary")!);
  await waitFor(() => expect(remove.disabled).toBe(true));
  expect(document.activeElement).not.toBe(remove);
  expect(document.activeElement).not.toBe(document.body);
});

it("lets the user change only the name of a new setting, because the server ignores a new name in an update", async () => {
  await open("Interpreter settings");
  expect(await screen.findByLabelText("Name")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  expect(screen.getByLabelText("Name")).toHaveProperty("disabled", false);
});

it("shows an error and sends nothing for a new setting without a name", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.input(screen.getByPlaceholderText("Setting name"), { target: { value: "extra" } });
  fireEvent.click(screen.getByText("Add"));
  fireEvent.input(screen.getByLabelText("Name"), { target: { value: " " } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Enter a name\./);
  expect(calls("zeppelin.interpreter.setting.create")).toEqual([]);
});

it("hides the form for a new setting in the other tabs", async () => {
  await open("Interpreter settings");
  await screen.findByDisplayValue("local");
  fireEvent.click(screen.getByTitle("Add"));
  fireEvent.click(screen.getByRole("tab", { name: "Repository settings" }));
  expect(screen.queryByPlaceholderText("Setting name")).toBeNull();
});

it("does not show a password in the tooltip of its cell", async () => {
  const server = call.getMockImplementation()!;
  const jdbc = setting("jdbc");
  jdbc.properties = { password: { name: "password", value: "not-for-all", type: "password" } };
  call.mockImplementation(async (method: string) => (method === "zeppelin.interpreters" ? [jdbc] : server(method)));
  await open("Interpreter settings");
  await screen.findByDisplayValue("not-for-all");
  expect(document.querySelector('[title*="not-for-all"]')).toBeNull();
});

it("shows an error and sends nothing for a dependency without an artifact", async () => {
  await open("Interpreter settings");
  fireEvent.input(await screen.findByDisplayValue("a:b:1"), { target: { value: "" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Enter the artifact of each dependency/);
  expect(calls("zeppelin.interpreter.setting.update")).toEqual([]);
});

it("shows why Zeppelin cannot use a setting", async () => {
  spark = { ...setting("spark"), status: "ERROR", errorReason: "Cannot fetch dependencies for a:b:1" };
  await open("Interpreter settings");
  expect(await screen.findByText("Cannot fetch dependencies for a:b:1")).toBeTruthy();
});
