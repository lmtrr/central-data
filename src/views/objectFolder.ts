import { createInfiniteQuery } from "@tanstack/solid-query";
import { createEffect, createMemo } from "solid-js";
import { unwrap } from "solid-js/store";
import { otherStorageError, pathInConnection } from "../connections/location";
import { connExtras } from "../connections/params";
import type { Connection, ObjectStoreType } from "../connections/types";
import { errorText } from "../errorText";
import { callSidecar } from "../sidecar";
import { reportError } from "../status";
import { objectStore, type ObjectPage } from "./objectStores";
import { createServerSignal } from "./serverSignal";
import { invalidatePreviews, queryClient } from "./spark/query";

export const ROOT = "";
const STALE_MS = 10_000;

export interface ObjectEntry {
  name: string;
  key: string;
  folder: boolean;
  size?: number;
  lastModified?: string | null;
  storageClass?: string | null;
}

/** A folder prefix ends with a slash. */
export function normalizePrefix(raw: string): string {
  const path = raw.replace(/^\/+/, "");
  return path === ROOT || path.endsWith("/") ? path : `${path}/`;
}

export function parentPrefix(prefix: string): string {
  return prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
}

function toEntries(page: ObjectPage): ObjectEntry[] {
  return [
    ...page.folders.map((f) => ({ name: f.name, key: f.path, folder: true })),
    ...page.objects.map((o) => ({ ...o, folder: false })),
  ];
}

// Azure lists a folder and its marker separately, and they can be on different pages.
const uniqueKeys = (entries: ObjectEntry[]) => [...new Map(entries.map((e) => [e.key, e])).values()];

/** The open folder of an object store, its loaded items, and the selection. */
export function createObjectFolder(conn: () => Connection, service: ObjectStoreType) {
  const listMethod = `${service}.list`;
  const store = objectStore(service);
  const [prefix, setPrefix] = createServerSignal<string>(conn, ROOT);
  const [draft, setDraft] = createServerSignal<string>(conn, ROOT);
  const [filter, setFilter] = createServerSignal(conn, "");
  // The server finds the names that start with this text. The filter finds a text in the loaded items only.
  const [startsWith, setStartsWith] = createServerSignal(conn, "");
  const [selectedKeys, setSelectedKeys] = createServerSignal<ReadonlySet<string>>(conn, new Set());

  const [enteredKey, setEnteredKey] = createServerSignal<string | null>(conn, null);
  const [keyToSelect, setKeyToSelect] = createServerSignal<string | null>(conn, null);

  // The prefix is a part of the query key, so a late answer for a different folder does not show.
  const listing = createInfiniteQuery(() => {
    const folder = prefix();
    const search = startsWith();
    return {
      queryKey: [conn().id, listMethod, store.source(conn()), folder, search] as const,
      queryFn: ({ pageParam }: { pageParam: string | null }) => callSidecar<ObjectPage>(
        listMethod,
        { ...connExtras(conn()), prefix: folder, ...(search ? { startsWith: search } : {}), ...(pageParam ? { continuationToken: pageParam } : {}) },
        conn().id,
      ),
      initialPageParam: null as string | null,
      getNextPageParam: (last: ObjectPage) => last.nextToken,
      staleTime: STALE_MS,
    };
  }, () => queryClient);
  const entries = createMemo(() => uniqueKeys(unwrap(listing.data?.pages ?? []).flatMap(toEntries)));
  const loadMore = () => void listing.fetchNextPage();

  function refresh() {
    void listing.refetch();
    invalidatePreviews(conn().id, service);
  }

  function go(next: string) {
    setPrefix(next);
    setDraft(next);
    setSelectedKeys(new Set<string>());
    setFilter("");
    setStartsWith("");
    setEnteredKey(null);
    setKeyToSelect(null);
  }

  function enter(folder: string) {
    go(folder);
    if (folder !== ROOT) setEnteredKey(folder.slice(0, -1));
  }

  /** Opens the folder of the object if the address is the address of an object. */
  async function showObject(key: string) {
    const folder = parentPrefix(key);
    const name = key.slice(folder.length);
    const list = (search: object) => callSidecar<ObjectPage>(listMethod, { ...connExtras(conn()), prefix: folder, ...search }, conn().id);
    const hasObject = (page: ObjectPage) => page.objects.some((o) => o.key === key);
    try {
      const first = await list({});
      const isOnFirstPage = hasObject(first);
      const exists = isOnFirstPage || (first.nextToken !== null && hasObject(await list({ startsWith: name })));
      if (!exists || prefix() !== `${key}/` || draft() !== prefix()) return;
      go(folder);
      if (!isOnFirstPage) setStartsWith(name);
      setKeyToSelect(key);
    } catch (e) {
      // The view already shows the answer for the address.
      console.warn("the app cannot look for an object with this address", e);
    }
  }

  createEffect(() => {
    const key = enteredKey();
    if (key === null || listing.isLoading) return;
    setEnteredKey(null);
    if (!listing.hasNextPage && entries().length === 0) void showObject(key);
  });
  createEffect(() => {
    const key = keyToSelect();
    if (key === null || !entries().some((e) => e.key === key)) return;
    setKeyToSelect(null);
    setSelectedKeys(new Set([key]));
  });

  function goToParent() {
    if (prefix() !== ROOT) go(parentPrefix(prefix()));
  }

  function submitPath() {
    if (draft() === prefix()) return refresh();
    const text = draft().trim();
    const path = pathInConnection(text, conn());
    if (path === null) return reportError(otherStorageError(text, conn()));
    enter(normalizePrefix(path));
  }

  return {
    prefix, draft, setDraft, go, enter, goToParent, submitPath,
    entries, refresh, loadMore,
    /** The server has more items than the list. */
    isPartial: () => listing.hasNextPage,
    isFetching: () => listing.isFetching,
    loading: () => listing.isLoading || listing.isFetchingNextPage,
    error: () => (listing.error ? errorText(listing.error) : null),
    retry: () => (listing.isFetchNextPageError ? loadMore() : refresh()),
    filter, setFilter, startsWith, setStartsWith,
    selectedKeys, setSelectedKeys,
  };
}
