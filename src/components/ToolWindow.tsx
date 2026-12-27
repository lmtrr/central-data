import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { EDIT_CONNECTION_EVENT, OPEN_CONNECTION_MENU_EVENT, type AddConnectionRequest } from "../addConnection";
import { s3Defaults } from "../connections/s3Providers";
import { checkConnection, forgetCheck, markReachable } from "../connections/status";
import type { Connection } from "../connections/types";
import { sidebarMode } from "../sidebar";
import { connectionById } from "../store";
import { queryClient } from "../views/spark/query";
import AddConnectionMenu from "./AddConnectionMenu";
import ConnectionDialog from "./ConnectionDialog";
import ConnectionsPanel from "./explorer/ConnectionsPanel";
import type { Explorer } from "./explorer/explorer";
import NotebooksPanel from "./explorer/NotebooksPanel";
import { createNoteLists } from "./explorer/noteLists";
import { createTreeState } from "./explorer/treeState";
import { createTunnels } from "./explorer/tunnels";
import { placeBelow, type MenuPlace } from "./menuPlace";

const DEFAULT_MENU_PLACE: MenuPlace = { x: 40, y: 40 };
const ZEPPELIN_DEFAULTS = { zeppelinAnonymous: true, zeppelinNotify: true, zeppelinNotifySec: 60 };

interface OpenDialog { conn: Connection; isNew: boolean }
interface AddMenu extends MenuPlace { groupId?: string }

/** The side bar with the connections or the notebooks, and the dialog of a connection. */
export default function ToolWindow() {
  const [dialog, setDialog] = createSignal<OpenDialog | null>(null);
  const [addMenu, setAddMenu] = createSignal<AddMenu | null>(null);
  let addButton: HTMLButtonElement | undefined;

  const tree = createTreeState();
  const tunnels = createTunnels();
  const notes = createNoteLists({ tree, isDialogOpen: () => dialog() !== null });
  const explorer: Explorer = { tree, notes, tunnels };

  const openAddMenu = (x: number, y: number, groupId?: string) => setAddMenu({ x, y, groupId });

  // A click from the keyboard has no mouse position.
  function openAddMenuBelow(button?: HTMLElement) {
    setAddMenu(button ? placeBelow(button) : DEFAULT_MENU_PLACE);
  }

  // The button must have the focus again before the form opens, because the form gives it back at its end.
  function addFromMenu(menuId: string, groupId?: string) {
    setAddMenu(null);
    addConnection(menuId, groupId);
  }

  function addConnection(menuId: string, groupId?: string) {
    const defaults = s3Defaults(menuId);
    setDialog({
      isNew: true,
      conn: {
        id: crypto.randomUUID(),
        name: "",
        ...defaults,
        enabled: true,
        ...(groupId ? { groupId } : {}),
        ...(defaults.type === "zeppelin" ? ZEPPELIN_DEFAULTS : {}),
      },
    });
  }

  const editConnection = (conn: Connection) => setDialog({ conn, isNew: false });

  const onAddConnection = (e: Event) => {
    const { menuId, anchor } = (e as CustomEvent<AddConnectionRequest>).detail;
    if (!menuId) return openAddMenuBelow(anchor ?? addButton);
    // The palette also opens above the dialog. A new connection would mix with the text in the open form.
    if (!dialog()) addConnection(menuId);
  };
  const onEditConnection = (e: Event) => {
    const conn = connectionById((e as CustomEvent<string>).detail);
    if (conn && !dialog()) editConnection(conn);
  };
  onMount(() => {
    window.addEventListener(OPEN_CONNECTION_MENU_EVENT, onAddConnection);
    window.addEventListener(EDIT_CONNECTION_EVENT, onEditConnection);
  });
  onCleanup(() => {
    window.removeEventListener(OPEN_CONNECTION_MENU_EVENT, onAddConnection);
    window.removeEventListener(EDIT_CONNECTION_EVENT, onEditConnection);
  });

  // An old failure must not stay when the server answers a view.
  onCleanup(queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    const [id] = event.query.queryKey;
    if (typeof id === "string") markReachable(id);
  }));

  function onSaved(conn: Connection) {
    if (conn.enabled === false) void tunnels.closeUnused(conn.id);
    else tunnels.close(conn.id);
    void queryClient.resetQueries({ queryKey: [conn.id] });
    if (conn.type === "zeppelin") void notes.load(conn);
    // A new password does not change the connection, so a test with the old password can still run.
    forgetCheck(conn.id);
    void checkConnection(conn.id);
  }

  // Both panels stay in memory, so each one keeps its filter and its scroll position.
  const connectionsPanel = (
    <ConnectionsPanel
      explorer={explorer}
      openAddMenu={openAddMenu}
      openAddMenuBelow={openAddMenuBelow}
      onEdit={editConnection}
      addButtonRef={(button) => { addButton = button; }}
    />
  );
  const notebooksPanel = <NotebooksPanel explorer={explorer} />;

  return (
    <>
      <Show when={sidebarMode() === "notebooks"} fallback={connectionsPanel}>
        {notebooksPanel}
      </Show>
      <Show when={dialog()}>
        {(open) => <ConnectionDialog conn={open().conn} isNew={open().isNew} onClose={() => setDialog(null)} onSaved={onSaved} />}
      </Show>
      <Show when={addMenu()}>
        {(menu) => (
          <AddConnectionMenu x={menu().x} y={menu().y} opener={menu().opener} onPick={(id) => addFromMenu(id, menu().groupId)} onClose={() => setAddMenu(null)} />
        )}
      </Show>
    </>
  );
}
