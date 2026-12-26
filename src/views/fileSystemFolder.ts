import { createEffect, createMemo } from "solid-js";
import { otherStorageError, pathInConnection } from "../connections/location";
import { connExtras } from "../connections/params";
import type { Connection, FileSystemType } from "../connections/types";
import { callSidecar } from "../sidecar";
import { compareNames } from "../sortOrder";
import { reportError } from "../status";
import { setting } from "../store";
import { parentPath } from "./fileSystemChanges";
import { FILE_SYSTEMS, isFolder, type FileEntry } from "./fileSystems";
import { createServerSignal, serverAddress } from "./serverSignal";
import { cachedQuery, invalidatePreviews, sparkQuery } from "./spark/query";

export const ROOT = "/";
export const LIST_STALE_MS = 10_000;
export const SHOW_HIDDEN_FILES = "showHiddenFiles";
const HOME = "~";

function normalizePath(raw: string): string {
  const parts = raw.split("/").filter(Boolean);
  return ROOT + parts.join("/");
}

const foldersFirst = (a: FileEntry, b: FileEntry) =>
  Number(isFolder(b)) - Number(isFolder(a)) || compareNames(a.pathSuffix, b.pathSuffix);

/** The open folder of a file system, its items, and the selection. */
export function createFileSystemFolder(conn: () => Connection, service: FileSystemType) {
  const fs = FILE_SYSTEMS[service];
  const method = (name: string) => `${service}.${name}`;
  // No path means that the server did not tell the home folder yet.
  const [path, setPath] = createServerSignal<string | null>(conn, fs.startsInHome ? null : ROOT);
  const [draft, setDraft] = createServerSignal(conn, path() ?? "");
  const [filter, setFilter] = createServerSignal(conn, "");
  const [selectedPaths, setSelectedPaths] = createServerSignal<ReadonlySet<string>>(conn, new Set());
  const [enteredPath, setEnteredPath] = createServerSignal<string | null>(conn, null);
  const [fileToSelect, setFileToSelect] = createServerSignal<string | null>(conn, null);
  // The settings of the connection are in the parameters, so a change of them does not use the old answer.
  const home = cachedQuery(() => [conn().id, method("home"), connExtras(conn())], readHome, LIST_STALE_MS, () => path() === null);
  const entries = sparkQuery<FileEntry[]>(conn, method("list"), () => ({ path: path() }), LIST_STALE_MS, () => path() !== null);
  const shown = () => (path() === null ? home : entries);
  const showsHidden = () => setting(SHOW_HIDDEN_FILES, false);
  // A home folder has many hidden files. In a file system for data, a dot file is a normal find.
  const hidesDotFiles = () => fs.startsInHome && !showsHidden() && !filter().trim().startsWith(".");
  const isHidden = (name: string) => name.startsWith(".") && hidesDotFiles();
  const listed = createMemo(() => (entries.data() ?? []).filter((e) => !isHidden(e.pathSuffix)).sort(foldersFirst));
  async function readHome() {
    const server = serverAddress(conn());
    const folder = await callSidecar<{ path: string }>(method("home"), connExtras(conn()), conn().id);
    return { path: folder.path, server };
  }

  function go(next: string) {
    const clean = normalizePath(next);
    setPath(clean);
    setDraft(clean);
    setSelectedPaths(new Set<string>());
    setFilter("");
    setEnteredPath(null);
    setFileToSelect(null);
  }

  function enter(address: string) {
    const entered = pathInConnection(address, conn());
    if (entered === null) return reportError(otherStorageError(address, conn()));
    go(entered);
    setEnteredPath(path());
  }

  /** Opens the folder of the file if the address is the address of a file. */
  async function showFile(address: string) {
    const folder = parentPath(address);
    try {
      const siblings = await callSidecar<FileEntry[]>(method("list"), { baseUrl: conn().url, ...connExtras(conn()), path: folder }, conn().id);
      // macOS can store a name in its decomposed form, and typed text has the composed form.
      const file = siblings.find((e) => e.path.normalize() === address.normalize() && !isFolder(e));
      if (!file || path() !== address || draft() !== address) return;
      go(folder);
      if (isHidden(file.pathSuffix)) setFilter(file.pathSuffix);
      setFileToSelect(file.path);
    } catch (e) {
      // The view already shows the answer for the address.
      console.warn("the app cannot look for a file with this address", e);
    }
  }

  createEffect(() => {
    const address = enteredPath();
    if (address === null || address === ROOT || entries.loading()) return;
    // HDFS lists a file as its own content. The other servers refuse the list of a file.
    const canBeFile = entries.error() !== null || entries.data()?.some((e) => e.path === address);
    setEnteredPath(null);
    if (canBeFile) void showFile(address);
  });
  createEffect(() => {
    const file = fileToSelect();
    if (file === null || !listed().some((e) => e.path === file)) return;
    setFileToSelect(null);
    setSelectedPaths(new Set([file]));
  });

  const hasParent = () => path() !== null && path() !== ROOT;
  function goToParent() {
    if (hasParent()) go(parentPath(path()!));
  }

  async function submitPath() {
    const text = draft().trim();
    if (!fs.startsInHome || (text !== HOME && !text.startsWith(`${HOME}/`))) return enter(text);
    try {
      const folder = await callSidecar<{ path: string }>(method("home"), { ...connExtras(conn()), folder: HOME }, conn().id);
      // The user can change the text during the request.
      if (draft().trim() === text) enter(folder.path + text.slice(HOME.length));
    } catch (e) {
      reportError(e);
    }
  }

  createEffect(() => {
    const folder = home.data();
    // After an edit of the address, the query shows the answer of the old server for a moment.
    if (path() === null && folder?.server === serverAddress(conn())) go(folder.path);
  });

  function refresh() {
    shown().reload();
    invalidatePreviews(conn().id, service);
  }

  return {
    path, draft, setDraft, go, enter, submitPath, hasParent, goToParent,
    /** All items of the folder, also the items that the list does not show. */
    entries: () => entries.data() ?? [],
    listed, showsHidden, hidesDotFiles, filter, setFilter,
    loading: () => shown().loading(),
    error: () => shown().error(),
    refresh,
    selectedPaths, setSelectedPaths,
  };
}
