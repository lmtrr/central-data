import type { Connection } from "./types";

type HdfsNode = "nameNode" | "dataNode";
type WebScheme = "http" | "https";

const NODES: Record<HdfsNode, { label: string; example: string; ports: Record<WebScheme, number>; httpsPorts: number[] }> = {
  nameNode: { label: "NameNode", example: "namenode:9870", ports: { http: 9870, https: 9871 }, httpsPorts: [9871, 50470] },
  dataNode: { label: "DataNode", example: "datanode:9864", ports: { http: 9864, https: 9865 }, httpsPorts: [9865, 50475] },
};
const WEBHDFS_SCHEMES: Record<string, WebScheme> = { webhdfs: "http", swebhdfs: "https" };
const FULL_URL = /^https?:\/\/[^/]/i;
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;
const HOST_PORT_PATH = /^(\[[^\]\s]+\]|[^\s:/?#@[\]]+)(?::(\d+))?(\/\S*)?$/;

// URL.canParse needs Safari 17, and the web view of macOS 12 can be older.
export function isUrl(text: string): boolean {
  // The URL class encodes a space in the path, but the sidecar refuses it.
  if (/\s/.test(text)) return false;
  try {
    new URL(text);
    return true;
  } catch {
    return false;
  }
}

/** With an error, `url` is the text that the user entered. */
export function parseHdfsAddress(input: string, node: HdfsNode): { url: string; error?: string } {
  const text = input.trim();
  const { label, example, ports, httpsPorts } = NODES[node];
  const invalid = { url: text, error: `Enter a valid address, for example ${example}` };
  if (FULL_URL.test(text)) return isUrl(text) ? { url: text } : invalid;

  const scheme = SCHEME.exec(text)?.[1].toLowerCase();
  if (scheme === "hdfs") {
    return { url: text, error: `hdfs:// is the RPC address. Enter the web address of the ${label}, for example ${example}` };
  }
  const webScheme = scheme && WEBHDFS_SCHEMES[scheme];
  if (scheme && !webScheme) return invalid;

  const match = HOST_PORT_PATH.exec(text.replace(SCHEME, ""));
  if (!match) return invalid;
  const [, host, port, path = ""] = match;
  if (port && Number(port) === 0) return invalid;
  const urlScheme = webScheme || (httpsPorts.includes(Number(port)) ? "https" : "http");
  const url = `${urlScheme}://${host}:${port ?? ports[urlScheme]}${path}`;
  return isUrl(url) ? { url } : invalid;
}

export function withHdfsUrls(conn: Connection): Connection {
  if (conn.type !== "hdfs") return conn;
  return {
    ...conn,
    ...(conn.url ? { url: parseHdfsAddress(conn.url, "nameNode").url } : {}),
    ...(conn.dataNodeUrl ? { dataNodeUrl: parseHdfsAddress(conn.dataNodeUrl, "dataNode").url } : {}),
    ...(conn.standbyUrl ? { standbyUrl: parseHdfsAddress(conn.standbyUrl, "nameNode").url } : {}),
  };
}
