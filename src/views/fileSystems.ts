import type { Col } from "../components/DataTable";
import type { Connection, FileSystemType } from "../connections/types";
import { hdfsBrowserUrl } from "../links";

export interface FileEntry {
  pathSuffix: string;
  path: string;
  type: string;
  link?: boolean;
  length: number;
  owner?: string;
  group?: string;
  permission?: string;
  replication?: number;
  blockSize?: number;
  modificationTime?: number;
}

const FOLDER = "DIRECTORY";
const OTHER = "OTHER";

export const isFolder = (e: FileEntry) => e.type === FOLDER;
/** An item without content that the app can read, for example a socket or a link without a target. */
export const isOther = (e: FileEntry) => e.type === OTHER;
export const isFile = (e: FileEntry) => !isFolder(e) && !isOther(e);

function kindOf(e: FileEntry): string {
  if (isFolder(e)) return "Folder";
  return isOther(e) ? "Other" : "File";
}

const kindLabel = (e: FileEntry) => (e.link ? `${kindOf(e)} link` : kindOf(e));

const LINK_KIND_WIDTH = 100;

interface Rule { pattern: RegExp; error: string }

interface FileSystem {
  startsInHome: boolean;
  hasFolderSummary: boolean;
  columns: Col<FileEntry>[];
  name: Rule;
  permission: Rule;
  deleteMessage: (e: FileEntry) => string;
  browserUrl?: (conn: Connection, path: string) => string;
}

const COMMON_COLUMNS: Col<FileEntry>[] = [
  { id: "name", header: "Name", accessor: (e) => e.pathSuffix, width: 320 },
  { id: "kind", header: "Kind", accessor: kindLabel, width: 80 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.length), width: 100 },
  { id: "modified", header: "Modified", kind: "date", accessor: (e) => e.modificationTime, width: 170 },
  { id: "owner", header: "Owner", accessor: (e) => e.owner, width: 100 },
  { id: "group", header: "Group", accessor: (e) => e.group, width: 110 },
  { id: "permission", header: "Permission", accessor: (e) => e.permission, width: 100 },
];

const deletedItem = (e: FileEntry) => (isFolder(e) ? `the folder ${e.path} and all its content` : e.path);

const HDFS: FileSystem = {
  startsInHome: false,
  hasFolderSummary: true,
  columns: [
    ...COMMON_COLUMNS,
    { id: "replication", header: "Replication", kind: "number", accessor: (e) => (isFolder(e) ? null : e.replication), width: 100 },
    { id: "blockSize", header: "Block Size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.blockSize), width: 110, defaultHidden: true },
  ],
  name: { pattern: /^[^/:]+$/, error: "A name cannot be empty and cannot contain / or :" },
  permission: {
    pattern: /^[01]?[0-7]{3}$/,
    error: "A permission has three octal digits, for example 644. A fourth digit in front can be 0 or 1.",
  },
  deleteMessage: (e) => `The app deletes ${deletedItem(e)} from HDFS. It does not go to the HDFS trash. You cannot undo this.`,
  browserUrl: (conn, path) => hdfsBrowserUrl(conn.url ?? "", path),
};

const SFTP: FileSystem = {
  startsInHome: true,
  hasFolderSummary: false,
  columns: COMMON_COLUMNS.map((c) => (c.id === "kind" ? { ...c, width: LINK_KIND_WIDTH } : c)),
  name: { pattern: /^[^/]+$/, error: "A name cannot be empty and cannot contain /" },
  permission: { pattern: /^[0-7]{3,4}$/, error: "A permission has three or four octal digits, for example 644." },
  deleteMessage: (e) => (e.link
    ? `The app deletes only the link ${e.path}, and not its target. You cannot undo this.`
    : `The app deletes ${deletedItem(e)} from the server. You cannot undo this.`),
};

export const FILE_SYSTEMS: Record<FileSystemType, FileSystem> = { hdfs: HDFS, sftp: SFTP };
