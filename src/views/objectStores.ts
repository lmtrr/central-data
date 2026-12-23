import type { Connection, ObjectStoreType } from "../connections/types";

interface ObjectFolder { name: string; path: string }
interface StoredObject { name: string; key: string; size: number; lastModified: string | null; storageClass: string | null }
export interface ObjectPage { folders: ObjectFolder[]; objects: StoredObject[]; nextToken: string | null }

interface ObjectStore {
  name: string;
  /** The name of the bucket or the container. */
  root: (conn: Connection) => string;
  /** The fields of the connection that select the objects. */
  source: (conn: Connection) => unknown;
  uri: (conn: Connection, key: string) => string;
  uriLabel: string;
  classLabel: string;
  /** The end of the warning before a delete. */
  deleteNote: (root: string) => string;
}

const S3: ObjectStore = {
  name: "S3",
  root: (conn) => conn.s3?.bucket ?? "",
  source: (conn) => conn.s3,
  uri: (conn, key) => `s3://${S3.root(conn)}/${key}`,
  uriLabel: "Copy S3 URI",
  classLabel: "Storage Class",
  deleteNote: (root) => `from the bucket ${root}. You cannot undo this, unless the bucket keeps versions.`,
};

const DFS_HOST = "dfs.core.windows.net";

// Spark uses the "dfs" address of the account. A national cloud has a different domain.
function dfsHost(conn: Connection): string {
  const account = conn.username ?? "";
  const [, domain] = conn.azure?.endpoint?.match(/^https?:\/\/[^./]+\.blob\.([^/:]+)\/?$/i) ?? [];
  return `${account}.${domain ? `dfs.${domain}` : DFS_HOST}`;
}

const AZURE: ObjectStore = {
  name: "Azure",
  root: (conn) => conn.azure?.container ?? "",
  source: (conn) => [conn.azure, conn.username],
  uri: (conn, key) => `abfss://${AZURE.root(conn)}@${dfsHost(conn)}/${key}`,
  uriLabel: "Copy ABFS URI",
  classLabel: "Access Tier",
  deleteNote: (root) => `from the container ${root}. You cannot undo this, unless the storage account keeps deleted blobs.`,
};

const OBJECT_STORES: Record<ObjectStoreType, ObjectStore> = { s3: S3, azure: AZURE };

export const isObjectStore = (type: string): type is ObjectStoreType => Object.hasOwn(OBJECT_STORES, type);

export function objectStore(type: string): ObjectStore {
  if (!isObjectStore(type)) throw new Error(`${type} is not an object store`);
  return OBJECT_STORES[type];
}

export const objectUri = (conn: Connection, key: string) => objectStore(conn.type).uri(conn, key);
