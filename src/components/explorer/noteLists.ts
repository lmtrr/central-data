import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { CancelledError } from "@tanstack/solid-query";
import type { Connection } from "../../connections/types";
import { NOTES_CHANGED_EVENT } from "../../dragdrop";
import { reportError } from "../../status";
import { sidebarMode } from "../../sidebar";
import { connectionById, connectionLoads, state } from "../../store";
import { serverAddress } from "../../views/serverSignal";
import { queryClient } from "../../views/spark/query";
import { notesTree, type NoteNode } from "../../zeppelin/noteTree";
import { noteListQuery, updateNoteTabs } from "../../zeppelin/noteList";
import type { TreeState } from "./treeState";

type NoteLoad = "loading" | "failed" | "loaded";
export type NoteLists = ReturnType<typeof createNoteLists>;

interface Options {
  tree: TreeState;
  /** The dialog loads the notes itself after it saves. */
  isDialogOpen: () => boolean;
}

const isZeppelin = (conn: Connection) => conn.type === "zeppelin";

export const zeppelinConnections = () => state.connections.filter((c) => isZeppelin(c) && c.enabled !== false);

/** The note trees of the Zeppelin connections. */
export function createNoteLists(options: Options) {
  const [notes, setNotes] = createSignal<Record<string, NoteNode[]>>({});
  const [loads, setLoads] = createSignal<Record<string, NoteLoad>>({});
  const isShown = (conn: Connection) => sidebarMode() === "notebooks" || options.tree.isOpen(conn.id) === true;
  const setLoad = (connId: string, load: NoteLoad) => setLoads((all) => ({ ...all, [connId]: load }));

  async function load(conn: Connection) {
    if (conn.enabled === false) return;
    setLoad(conn.id, "loading");
    try {
      const list = await queryClient.fetchQuery(noteListQuery(conn));
      setNotes((all) => ({ ...all, [conn.id]: notesTree(list) }));
      setLoad(conn.id, "loaded");
      updateNoteTabs(conn.id, list);
    } catch (e) {
      if (e instanceof CancelledError) return;
      setLoad(conn.id, "failed");
      reportError(e);
    }
  }

  async function refresh(conn: Connection) {
    const { queryKey } = noteListQuery(conn);
    // A request that runs already can give the list from before a change.
    await queryClient.cancelQueries({ queryKey });
    await queryClient.invalidateQueries({ queryKey });
    await load(conn);
  }

  function forget(connId: string) {
    setNotes(({ [connId]: _forgotten, ...others }) => others);
    setLoads(({ [connId]: _forgotten, ...others }) => others);
  }

  const onNotesChanged = (e: Event) => {
    const conn = connectionById((e as CustomEvent<string>).detail);
    if (conn) void refresh(conn);
  };
  onMount(() => window.addEventListener(NOTES_CHANGED_EVENT, onNotesChanged));
  onCleanup(() => window.removeEventListener(NOTES_CHANGED_EVENT, onNotesChanged));

  const servers = createMemo(() => new Map(state.connections.filter(isZeppelin).map((c) => [c.id, serverAddress(c)])));
  // The notes of a removed connection, or of the old server of an edited one, must not stay in the tree.
  createEffect(on(servers, (now, before) => {
    for (const [id, server] of before ?? []) if (now.get(id) !== server) forget(id);
  }));

  // The saved connections come after the first mount. A new or copied connection does not start this, because its password can come later.
  createEffect(on([connectionLoads, sidebarMode], () => {
    for (const c of zeppelinConnections()) if (isShown(c) && !notes()[c.id]) void load(c);
  }));

  const disabledIds = () => state.connections.filter((c) => isZeppelin(c) && c.enabled === false).map((c) => c.id);
  // A tab can also enable a connection.
  createEffect(on(disabledIds, (_ids, before = []) => {
    if (options.isDialogOpen()) return;
    for (const c of zeppelinConnections()) if (before.includes(c.id)) void load(c);
  }));

  return {
    nodes: (connId: string): NoteNode[] | undefined => notes()[connId],
    isLoading: (connId: string) => loads()[connId] === "loading",
    hasFailed: (connId: string) => loads()[connId] === "failed",
    load, refresh,
  };
}
