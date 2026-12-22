import type { Connection } from "./types";

export const zeppelinAccount = (connectionId: string) => `${connectionId}:zeppelin`;

export const registryAccount = (connectionId: string) => `${connectionId}:registry`;

/** The keychain accounts of the logins that the connection uses. */
export function secretAccounts(conn: Connection): string[] {
  const zeppelinLogin = conn.type === "zeppelin" && conn.zeppelinAnonymous === false;
  return [
    ...(conn.authType === "basic" ? [conn.id] : []),
    ...(zeppelinLogin ? [zeppelinAccount(conn.id)] : []),
    ...(conn.kafka?.registryUsername ? [registryAccount(conn.id)] : []),
  ];
}

export const allAccounts = (connectionId: string): string[] =>
  [connectionId, zeppelinAccount(connectionId), registryAccount(connectionId)];

/** The keychain accounts that a removal must delete. */
export const accountsToDelete = (conn: Connection): string[] =>
  conn.secretsLeft ? allAccounts(conn.id) : secretAccounts(conn);
