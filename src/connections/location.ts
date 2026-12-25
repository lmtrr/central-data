import type { Connection } from "./types";
import { linkedId } from "./webLink";

const HDFS_SCHEMES = new Set(["hdfs", "viewfs", "webhdfs", "swebhdfs"]);
// Hadoop has its own schemes for Google Cloud Storage, Alibaba OSS and Tencent COS.
const S3_SCHEMES = new Set(["s3", "s3a", "s3n", "gs", "oss", "cosn"]);
const AZURE_SCHEMES = new Set(["abfs", "abfss", "wasb", "wasbs"]);
const LOCATION = /^([a-z0-9]+):\/\/([^/]*)(\/.*)?$/i;

/** Gives the path for a path or a full address that the user enters. The result is null for an address in a different storage. */
export function pathInConnection(text: string, conn: Connection): string | null {
  const linkedPath = conn.type === "hdfs" ? linkedId(conn, text) : undefined;
  if (linkedPath) return linkedPath;
  const address = text.match(LOCATION);
  if (!address) return text;
  const [, scheme, authority, path = "/"] = address;
  const isHere = conn.type === "hdfs" ? HDFS_SCHEMES.has(scheme.toLowerCase()) : holdsObjects(conn, scheme.toLowerCase(), authority);
  return isHere ? path : null;
}

export const otherStorageError = (address: string, conn: Connection) =>
  `The connection "${conn.name}" cannot open ${address}. Enter a path, or an address in the storage of this connection.`;

export interface StoragePlace { conn: Connection; folder: string }

/** Finds the connections that can show the folder of a table, for example hdfs://nn:8020/warehouse/orders. */
export function storagePlaces(location: string | null, connections: readonly Connection[]): StoragePlace[] {
  const [, scheme = "", authority = "", path = "/"] = location?.match(LOCATION) ?? [];
  const enabled = connections.filter((c) => c.enabled !== false);
  // A name service such as hdfs://prod does not tell the WebHDFS address, so the user selects the cluster.
  if (HDFS_SCHEMES.has(scheme.toLowerCase())) {
    return enabled.filter((c) => c.type === "hdfs").map((conn) => ({ conn, folder: path }));
  }
  const key = path.slice(1);
  const folder = key === "" || key.endsWith("/") ? key : `${key}/`;
  return enabled.filter((c) => holdsObjects(c, scheme.toLowerCase(), authority)).map((conn) => ({ conn, folder }));
}

function holdsObjects(conn: Connection, scheme: string, authority: string): boolean {
  if (S3_SCHEMES.has(scheme)) return conn.type === "s3" && conn.s3?.bucket === authority;
  if (!AZURE_SCHEMES.has(scheme) || conn.type !== "azure") return false;
  // For example data@account.dfs.core.windows.net.
  const [container, host = ""] = authority.split("@");
  return conn.azure?.container === container && conn.username === host.split(".")[0];
}
