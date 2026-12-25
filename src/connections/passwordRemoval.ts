import { invoke } from "@tauri-apps/api/core";
import { reportError } from "../status";
import { removeConnection } from "./changes";
import { setSetting, setting, state } from "../store";
import { savesEnded } from "../zeppelin/runningSaves";
import { accountsToDelete, allAccounts } from "./secrets";
import type { Connection } from "./types";

/** The setting has only the names of keychain accounts, and no password. */
const PASSWORDS_TO_DELETE_KEY = "passwordsToDelete";

function waitingAccounts(): string[] {
  const saved = setting<unknown>(PASSWORDS_TO_DELETE_KEY, []);
  return Array.isArray(saved) ? saved.filter((account) => typeof account === "string") : [];
}

// An import can bring back a connection with the same ID. Its accounts stay in the list until it is removed again.
const isInUse = (account: string) => state.connections.some((conn) => allAccounts(conn.id).includes(account));

async function deletePassword(account: string, owner: string): Promise<void> {
  try {
    await invoke("secret_delete", { connectionId: account });
  } catch (e) {
    reportError(`The password of ${owner} is still in the keychain: ${String(e)}`);
  }
  setSetting(PASSWORDS_TO_DELETE_KEY, waitingAccounts().filter((other) => other !== account));
}

function deletePasswords(accounts: string[], owner: string): void {
  for (const account of accounts) if (!isInUse(account)) void deletePassword(account, owner);
}

/** Removes the connection at once. The last save of a closed note needs the login, so the passwords go after it. */
export function removeWithPasswords(conn: Connection): void {
  const accounts = accountsToDelete(conn);
  if (accounts.length > 0) setSetting(PASSWORDS_TO_DELETE_KEY, [...new Set([...waitingAccounts(), ...accounts])]);
  try {
    removeConnection(conn.id);
  } finally {
    void savesEnded(conn.id).then(() => deletePasswords(accounts, `"${conn.name}"`));
  }
}

/** Deletes the passwords that a removal left because the app quit too early. Call it after the state is loaded. */
export function deleteLeftPasswords(): void {
  deletePasswords(waitingAccounts(), "a removed connection");
}
