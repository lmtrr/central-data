import type { Connection } from "./types";

export const zeppelinAccount = (connectionId: string) => `${connectionId}:zeppelin`;

/** The keychain accounts of the logins that the connection uses. */
export function secretAccounts(conn: Connection): string[] {
  const zeppelinLogin = conn.type === "zeppelin" && conn.zeppelinAnonymous === false;
  return [...(conn.authType === "basic" ? [conn.id] : []), ...(zeppelinLogin ? [zeppelinAccount(conn.id)] : [])];
}

/** The keychain accounts that a removal must delete. */
export const accountsToDelete = (conn: Connection): string[] =>
  conn.secretsLeft ? [conn.id, zeppelinAccount(conn.id)] : secretAccounts(conn);
