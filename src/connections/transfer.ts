import { invoke } from "@tauri-apps/api/core";
import { addImported, state } from "../store";
import type { ConnectionGroup } from "./groups";
import { CONNECTION_TYPE_LABELS, type Connection } from "./types";

const FILE_FORMAT = "central-data-connections";
const FILE_VERSION = 1;
const FILE_NAME = "central-data-connections.json";

// Only these fields leave or enter the app. A secret is never one of them.
const CONNECTION_FIELDS: Record<keyof Connection, true> = {
  id: true, name: true, type: true, url: true, masterUrl: true, nodeManagerUrl: true, jobHistoryUrl: true,
  username: true, authType: true, enabled: true, tunnel: true, proxy: true, timeoutSec: true,
  zeppelinUser: true, zeppelinAnonymous: true, zeppelinVersion: true, zeppelinNotify: true, zeppelinNotifySec: true,
  hdfsUser: true, dataNodeUrl: true, groupId: true, hive: true, kafka: true, s3: true,
};

export interface ConnectionFile { connections: Connection[]; groups: ConnectionGroup[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function knownFields(conn: Record<string, unknown>): Connection {
  return Object.fromEntries(Object.entries(conn).filter(([key]) => key in CONNECTION_FIELDS)) as unknown as Connection;
}

// A URL such as http://user:password@host has a secret in it.
function withoutUrlSecret(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.password) return url;
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

function withoutSecrets(conn: Connection): Connection {
  const known = knownFields({ ...conn });
  const urls = (["url", "masterUrl", "nodeManagerUrl", "jobHistoryUrl", "dataNodeUrl"] as const)
    .flatMap((key) => (known[key] ? [[key, withoutUrlSecret(known[key])]] : []));
  return { ...known, ...Object.fromEntries(urls) };
}

export function serializeConnections({ connections, groups }: ConnectionFile): string {
  return JSON.stringify({
    format: FILE_FORMAT, version: FILE_VERSION, groups, connections: connections.map(withoutSecrets),
  }, null, 2);
}

export function parseConnections(text: string): ConnectionFile {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  if (!isRecord(file) || file.format !== FILE_FORMAT) throw new Error("The file has no Central Data connections.");
  if (file.version !== FILE_VERSION) throw new Error("A different version of Central Data made this file.");
  const { connections, groups } = file;
  if (!Array.isArray(connections) || !connections.every((c) =>
    isRecord(c) && isText(c.id) && isText(c.name) && isText(c.type) && c.type in CONNECTION_TYPE_LABELS)) {
    throw new Error("The file has a connection that is not valid.");
  }
  if (!Array.isArray(groups) || !groups.every((g) => isRecord(g) && isText(g.id) && isText(g.name))) {
    throw new Error("The file has a group that is not valid.");
  }
  return {
    connections: connections.map(knownFields),
    groups: groups.map(({ id, name, parentId }) => ({ id, name, ...(isText(parentId) ? { parentId } : {}) })),
  };
}

/** The result is false when the user closes the file dialog. */
export function exportConnections(): Promise<boolean> {
  return invoke<boolean>("save_json", { name: FILE_NAME, text: serializeConnections(state) });
}

/** The result is the number of new connections, or null when the user closes the file dialog. */
export async function importConnections(): Promise<number | null> {
  const text = await invoke<string | null>("open_json");
  return text === null ? null : addImported(parseConnections(text));
}
