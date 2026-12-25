import { beforeEach, expect, it, vi } from "vitest";
import { clearMessages, messages } from "../status";
import { flushState, loadState, setState, state } from "../store";
import { trackSave } from "../zeppelin/runningSaves";
import { deleteLeftPasswords, removeWithPasswords } from "./passwordRemoval";
import type { Connection } from "./types";

const invoke = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));

const lab: Connection = { id: "lab", name: "lab", type: "zeppelin", url: "http://lab", authType: "basic", zeppelinAnonymous: false };
const deleted = () => invoke.mock.calls.filter(([command]) => command === "secret_delete").map(([, args]) => args.connectionId);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const savedState = () => store.set.mock.lastCall![1];

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  store.set.mockReset();
  clearMessages();
  setState({ connections: [lab], groups: [], tabs: [], settings: {} });
});

/** Removes the connection, and ends the app before the last save of a note ends. */
async function quitDuringRemoval() {
  const save = Promise.withResolvers<void>();
  void trackSave("lab", save.promise);
  removeWithPasswords(lab);
  await flushState();
  return { saved: JSON.parse(JSON.stringify(savedState())), save };
}

async function start(saved: unknown) {
  store.get.mockResolvedValue(saved);
  await loadState();
  deleteLeftPasswords();
  await settled();
}

it("deletes the passwords at the next start when the app quits before the last save ends", async () => {
  const { saved, save } = await quitDuringRemoval();
  expect(saved.connections).toEqual([]);
  expect(deleted()).toEqual([]);
  await start(saved);
  expect(deleted()).toEqual(["lab", "lab:zeppelin"]);
  await flushState();
  await start(savedState());
  expect(deleted()).toHaveLength(2);
  save.resolve();
  await settled();
});

it("tells about a password that the keychain keeps, and does not ask the keychain again at the next start", async () => {
  invoke.mockImplementation(async (command: string) => { if (command === "secret_delete") throw "keychain is locked"; return null; });
  removeWithPasswords(lab);
  await settled();
  expect(messages().map((m) => m.text)).toContain('The password of "lab" is still in the keychain: keychain is locked');
  await flushState();
  const { length } = deleted();
  await start(savedState());
  expect(deleted()).toHaveLength(length);
});

it("keeps the passwords of a connection that exists again after the wait or at the start", async () => {
  const { saved, save } = await quitDuringRemoval();
  setState("connections", [lab]);
  save.resolve();
  await settled();
  expect(deleted()).toEqual([]);
  await start({ ...saved, connections: [lab] });
  expect(state.connections).toHaveLength(1);
  expect(deleted()).toEqual([]);
});

it("ignores a damaged list of passwords", async () => {
  await start({ connections: [], settings: { passwordsToDelete: "broken" } });
  await start({ connections: [], settings: { passwordsToDelete: [1, "old"] } });
  expect(deleted()).toEqual(["old"]);
});
