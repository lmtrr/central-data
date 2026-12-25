import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { remoteName } from "./fileNames";
import { callSidecar } from "./sidecar";
import type { FileEntry } from "./views/fileSystems";
import { isObjectStore, type ObjectPage } from "./views/objectStores";

/** Gives the name for the upload of a local item to a remote folder. */
export type NameLookup = (localName: string, kind: "file" | "folder") => Promise<string>;

/** The result is null when no item has this name. */
type FindName = (name: string, kind: "file" | "folder") => Promise<string | null>;

function inFileSystem(service: WritableFileSystemType, conn: Connection, folder: string): FindName {
  let listing: Promise<FileEntry[]> | undefined;
  return async (name) => {
    listing ??= callSidecar<FileEntry[]>(`${service}.list`, { baseUrl: conn.url, ...connExtras(conn), path: folder }, conn.id);
    const names = (await listing).map((entry) => entry.pathSuffix);
    return names.includes(name) ? name : names.find((other) => remoteName(other) === name) ?? null;
  };
}

function inObjectStore(service: ObjectStoreType, conn: Connection, prefix: string): FindName {
  return async (name, kind) => {
    const decomposed = name.normalize("NFD");
    const startsWith = kind === "folder" ? `${decomposed}/` : decomposed;
    let page: ObjectPage | undefined;
    // The keys are in order, so the first page with items shows the exact name. Azure can give empty pages before it.
    do {
      page = await callSidecar<ObjectPage>(`${service}.list`, {
        ...connExtras(conn), prefix, startsWith, ...(page?.nextToken ? { continuationToken: page.nextToken } : {}),
      }, conn.id);
    } while (page.folders.length + page.objects.length === 0 && page.nextToken);
    const exists = kind === "folder"
      ? page.folders.length + page.objects.length > 0
      : page.objects.some((object) => object.name === decomposed);
    return exists ? decomposed : null;
  };
}

/** An older version of the app or a different tool can have written a name in its decomposed form. An upload then uses that name. */
export function createNameLookup(service: WritableFileSystemType | ObjectStoreType, conn: Connection, folder: string): NameLookup {
  const find = isObjectStore(service) ? inObjectStore(service, conn, folder) : inFileSystem(service, conn, folder);
  return async (localName, kind) => {
    const name = remoteName(localName);
    if (name.normalize("NFD") === name) return name;
    try {
      return await find(name, kind) ?? name;
    } catch (e) {
      console.warn("the app cannot look for a decomposed name", e);
      return name;
    }
  };
}
