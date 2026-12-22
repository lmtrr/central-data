import type { Connection } from "./types";

export const zeppelinAccount = (connectionId: string) => `${connectionId}:zeppelin`;

/** The keychain accounts of the logins that the connection uses. */
export function secretAccounts(conn: Connection): string[] {
  const zeppelinLogin = conn.type === "zeppelin" && conn.zeppelinAnonymous === false;
  return [...(conn.authType === "basic" ? [conn.id] : []), ...(zeppelinLogin ? [zeppelinAccount(conn.id)] : [])];
}
