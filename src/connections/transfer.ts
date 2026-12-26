import { invoke } from "@tauri-apps/api/core";
import { addImported } from "./changes";
import { state } from "../store";
import { isInsideGroup, type ConnectionGroup } from "./groups";
import { withHdfsUrls } from "./serviceAddress";
import { CONNECTION_TYPE_LABELS, type Connection } from "./types";

const FILE_FORMAT = "central-data-connections";
const FILE_VERSION = 1;
const FILE_NAME = "central-data-connections.json";

// Only these fields leave or enter the app. A secret is never one of them.
const FIELD_TYPES: Record<Exclude<keyof Connection, "secretsLeft">, "string" | "number" | "boolean" | "object"> = {
  id: "string", name: "string", type: "string", url: "string", masterUrl: "string", nodeManagerUrl: "string",
  jobHistoryUrl: "string", username: "string", authType: "string", enabled: "boolean", tunnel: "object", proxy: "object",
  timeoutSec: "number", zeppelinUser: "string", zeppelinAnonymous: "boolean", zeppelinVersion: "string",
  zeppelinNotify: "boolean", zeppelinNotifySec: "number", hdfsUser: "string", yarnUser: "string", dataNodeUrl: "string", standbyUrl: "string", groupId: "string",
  sftp: "object", local: "object", hive: "object", glue: "object", emr: "object", kafka: "object", s3: "object", azure: "object",
};

// The app cannot connect without these fields. The settings object has the name of the type.
const REQUIRED_SETTINGS: Record<string, string> = { kafka: "bootstrapServers", hive: "uri", sftp: "sshHost" };

// The keychain account of a password starts with the connection ID.
// A free ID could give the passwords of the app or of a different connection to the server in the file.
const APP_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface ConnectionFile { connections: Connection[]; groups: ConnectionGroup[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && APP_ID.test(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function knownFields(conn: Record<string, unknown>): Connection {
  return Object.fromEntries(Object.entries(conn).filter(([key]) => key in FIELD_TYPES)) as unknown as Connection;
}

function hasRequiredSettings(conn: Record<string, unknown>, type: string): boolean {
  const field = REQUIRED_SETTINGS[type];
  if (field === undefined) return true;
  const settings = conn[type];
  return isRecord(settings) && isText(settings[field]);
}

function isConnection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !isId(value.id) || !isText(value.name) || !isText(value.type)) return false;
  if (!(value.type in CONNECTION_TYPE_LABELS) || !hasRequiredSettings(value, value.type)) return false;
  return Object.entries(FIELD_TYPES).every(([key, type]) =>
    value[key] === undefined || (type === "object" ? isRecord(value[key]) : typeof value[key] === type));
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
  const urls = (["url", "masterUrl", "nodeManagerUrl", "jobHistoryUrl", "dataNodeUrl", "standbyUrl"] as const)
    .flatMap((key) => (known[key] ? [[key, withoutUrlSecret(known[key])]] : []));
  const { kafka, azure, s3, glue, emr } = known;
  const registryUrl = kafka?.schemaRegistryUrl;
  return {
    ...known,
    ...Object.fromEntries(urls),
    ...(kafka && registryUrl ? { kafka: { ...kafka, schemaRegistryUrl: withoutUrlSecret(registryUrl) } } : {}),
    ...(azure?.endpoint ? { azure: { ...azure, endpoint: withoutUrlSecret(azure.endpoint) } } : {}),
    ...(s3?.endpoint ? { s3: { ...s3, endpoint: withoutUrlSecret(s3.endpoint) } } : {}),
    ...(glue?.endpoint ? { glue: { ...glue, endpoint: withoutUrlSecret(glue.endpoint) } } : {}),
    ...(emr?.endpoint ? { emr: { ...emr, endpoint: withoutUrlSecret(emr.endpoint) } } : {}),
  };
}

export function serializeConnections({ connections, groups }: ConnectionFile): string {
  return JSON.stringify({
    format: FILE_FORMAT, version: FILE_VERSION, groups, connections: connections.map(withoutSecrets),
  }, null, 2);
}

// The sidebar starts at the top level, so it does not show groups that contain each other.
function withoutCircles(groups: ConnectionGroup[]): ConnectionGroup[] {
  return groups.map(({ id, name, parentId }) =>
    parentId === undefined || isInsideGroup(groups, parentId, id) ? { id, name } : { id, name, parentId });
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
  if (!Array.isArray(connections) || !connections.every(isConnection)) {
    throw new Error("The file has a connection that is not valid.");
  }
  if (!Array.isArray(groups) || !groups.every((g) => isRecord(g) && isText(g.id) && isText(g.name))) {
    throw new Error("The file has a group that is not valid.");
  }
  return {
    connections: connections.map((conn) => withHdfsUrls(knownFields(conn))),
    groups: withoutCircles(groups.map(({ id, name, parentId }) => ({ id, name, ...(isText(parentId) ? { parentId } : {}) }))),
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
