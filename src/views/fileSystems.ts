import type { Col } from "../components/DataTable";
import type { Connection, FileSystemType, WritableFileSystemType } from "../connections/types";
import { itemIcon } from "../fileIcons";
import { hdfsBrowserUrl, showInFinder } from "../links";

export interface FileEntry {
  pathSuffix: string;
  path: string;
  type: string;
  link?: boolean;
  length: number;
  owner?: string;
  group?: string;
  permission?: string;
  /** HDFS: the item has an access list, and the group digit of the permission is only its mask. */
  aclBit?: boolean;
  replication?: number;
  blockSize?: number;
  modificationTime?: number;
}

const FOLDER = "DIRECTORY";
const OTHER = "OTHER";

export const isFolder = (e: FileEntry) => e.type === FOLDER;
/** A link to a folder can lead back to a folder above it. */
export const isRealFolder = (e: FileEntry) => isFolder(e) && !e.link;
/** An item without content that the app can read, for example a socket or a link without a target. */
export const isOther = (e: FileEntry) => e.type === OTHER;
export const isFile = (e: FileEntry) => !isFolder(e) && !isOther(e);

function kindOf(e: FileEntry): string {
  if (isFolder(e)) return "Folder";
  return isOther(e) ? "Other" : "File";
}

const kindLabel = (e: FileEntry) => (e.link ? `${kindOf(e)} link` : kindOf(e));

/** The plus sign is the one that `hdfs dfs -ls` shows. */
export const permissionLabel = (e: FileEntry) => (e.permission && e.aclBit ? `${e.permission}+` : e.permission);

const LINK_KIND_WIDTH = 100;

interface Rule { pattern: RegExp; error: string }

interface FileSystem {
  readOnly: boolean;
  startsInHome: boolean;
  hasFolderSummary: boolean;
  columns: Col<FileEntry>[];
  browserUrl?: (conn: Connection, path: string) => string;
  reveal?: (path: string) => Promise<void>;
}

interface WritableFileSystem extends FileSystem {
  readOnly: false;
  name: Rule;
  permission: Rule;
  /** The end of the warning before a delete. */
  deleteNote: string;
  deleteMessage: (e: FileEntry) => string;
}

const COMMON_COLUMNS: Col<FileEntry>[] = [
  { id: "name", header: "Name", accessor: (e) => e.pathSuffix, icon: (e) => itemIcon(e.pathSuffix, isFolder(e)), width: 250, flexible: true },
  { id: "kind", header: "Kind", accessor: kindLabel, width: 70 },
  { id: "size", header: "Size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.length), width: 95 },
  { id: "modified", header: "Modified", kind: "date", accessor: (e) => e.modificationTime, width: 155 },
  { id: "owner", header: "Owner", accessor: (e) => e.owner, width: 85 },
  { id: "group", header: "Group", accessor: (e) => e.group, width: 85 },
  { id: "permission", header: "Permission", accessor: permissionLabel, width: 95 },
];

const deletedItem = (e: FileEntry) => (isFolder(e) ? `the folder ${e.path} and all its content` : e.path);

const LINK_COLUMNS = COMMON_COLUMNS.map((c) => (c.id === "kind" ? { ...c, width: LINK_KIND_WIDTH } : c));

const HDFS: WritableFileSystem = {
  readOnly: false,
  startsInHome: false,
  hasFolderSummary: true,
  columns: [
    ...COMMON_COLUMNS,
    { id: "replication", header: "Replication", kind: "number", accessor: (e) => (isFolder(e) ? null : e.replication), width: 92 },
    { id: "blockSize", header: "Block size", kind: "bytes", accessor: (e) => (isFolder(e) ? null : e.blockSize), width: 110, defaultHidden: true },
  ],
  name: { pattern: /^[^/:]+$/, error: "A name cannot be empty and cannot contain / or :" },
  permission: {
    pattern: /^[01]?[0-7]{3}$/,
    error: "A permission has three octal digits, for example 644. A fourth digit in front can be 0 or 1.",
  },
  deleteNote: "from HDFS. It does not go to the HDFS trash. You cannot undo this.",
  deleteMessage: (e) => `The app deletes ${deletedItem(e)} ${HDFS.deleteNote}`,
  browserUrl: (conn, path) => hdfsBrowserUrl(conn.url ?? "", path),
};

const SFTP: WritableFileSystem = {
  readOnly: false,
  startsInHome: true,
  hasFolderSummary: false,
  columns: LINK_COLUMNS,
  name: { pattern: /^[^/]+$/, error: "A name cannot be empty and cannot contain /" },
  permission: { pattern: /^[0-7]{3,4}$/, error: "A permission has three or four octal digits, for example 644." },
  deleteNote: "from the server. You cannot undo this.",
  deleteMessage: (e) => (e.link
    ? `The app deletes only the link ${e.path}, and not its target. You cannot undo this.`
    : `The app deletes ${deletedItem(e)} ${SFTP.deleteNote}`),
};

const LOCAL: FileSystem = {
  readOnly: true,
  startsInHome: true,
  hasFolderSummary: false,
  columns: LINK_COLUMNS,
  reveal: showInFinder,
};

export const FILE_SYSTEMS: Record<FileSystemType, FileSystem> & Record<WritableFileSystemType, WritableFileSystem> =
  { hdfs: HDFS, sftp: SFTP, local: LOCAL };

export const isWritable = (type: FileSystemType): type is WritableFileSystemType => !FILE_SYSTEMS[type].readOnly;
