import { isMac } from "./keys";
import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import PanelLeft from "lucide-solid/icons/panel-left";
import ChevronLeftIcon from "lucide-solid/icons/chevron-left";
import ChevronRightIcon from "lucide-solid/icons/chevron-right";
import Plus from "lucide-solid/icons/plus";
import Search from "lucide-solid/icons/search";
import Compass from "lucide-solid/icons/compass";
import NotebookPen from "lucide-solid/icons/notebook-pen";
import Database from "lucide-solid/icons/database";
import DatabaseWindow from "./components/DatabaseWindow";
import SettingsIcon from "lucide-solid/icons/settings";
import CircleHelp from "lucide-solid/icons/circle-question-mark";
import X from "lucide-solid/icons/x";
import { openLink } from "./links";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirmAtOnce, confirmDialog } from "./dialogs";
import { hasRunningTransfers, stopTransfersBeforeQuit, tellShellAboutTransfers } from "./quitTransfers";
import { callSidecar } from "./sidecar";
import ToolWindow from "./components/ToolWindow";
import TypeIcon from "./components/TypeIcon";
import { createTabDrag, moveTabElement } from "./components/tabDrag";
import { requestAddConnection } from "./addConnection";
import CommandPalette, { setPaletteOpen } from "./components/CommandPalette";
import DialogHost from "./components/DialogHost";
import ShortcutsDialog, { showShortcuts } from "./components/ShortcutsDialog";
import { requestFind } from "./find";
import ViewBoundary from "./components/ViewBoundary";
import { stepUiScale } from "./appearance";
import { installFileDrop } from "./dragdrop";
import { installDragOutFeedback } from "./dragout";
import { upsertConnection } from "./connections/changes";
import { showSidebar, sidebarMode, toggleSidebar, type SidebarMode } from "./sidebar";
import { connectionById, flushState, loadState, resetUnreadableState, saveState, setState, state, type OpenTab } from "./store";
import {
  activateTab, closeAllTabs, closeOtherTabs, closeTab, closeTabsToRight, reopenTab, navBack, navForward, openSettingsTab,
} from "./tabs";
import { requestRefresh } from "./refresh";
import { copyOrReport } from "./clipboard";
import { fallbackMenu, openContextMenu, setFallbackMenu } from "./contextmenu";
import PopupMenu, { type MenuItem } from "./components/PopupMenu";
import { breadcrumbTrail, headerActions } from "./breadcrumb";
import BreadcrumbTrail from "./components/BreadcrumbTrail";
import HomeView from "./views/HomeView";
import StatusBar from "./components/StatusBar";
import { reportError } from "./status";
import { deleteLeftPasswords } from "./connections/passwordRemoval";
import { shortAddress } from "./connections/address";
import { CONNECTION_TYPE_LABELS, type Connection } from "./connections/types";
import { isObjectStore } from "./views/objectStores";

const ZeppelinView = lazy(() => import("./views/zeppelin/ZeppelinView"));
const ZeppelinNotesView = lazy(() => import("./views/zeppelin/ZeppelinNotesView"));
const SparkConnectionView = lazy(() => import("./views/spark/SparkConnectionView"));
const FlinkView = lazy(() => import("./views/FlinkView"));
const SparkMasterView = lazy(() => import("./views/SparkMasterView"));
const YarnView = lazy(() => import("./views/YarnView"));
const FileSystemView = lazy(() => import("./views/FileSystemView"));
const HiveView = lazy(() => import("./views/HiveView"));
const EmrView = lazy(() => import("./views/EmrView"));
const KafkaView = lazy(() => import("./views/KafkaView"));
const ObjectStoreView = lazy(() => import("./views/ObjectStoreView"));
const FileView = lazy(() => import("./views/FileView"));
const SettingsView = lazy(() => import("./views/SettingsView"));
const README_URL = "https://github.com/lmtrr/central-data";
// The same value as --rail-w in styles.css.
const RAIL_WIDTH = 44;
const MIN_SIDEBAR = 180;
const MAX_SIDEBAR = 480;
const READ_ONLY_TEXT = ".console-text, .result-text, .failure-reason pre, .sql-plan, .text-diff";

function DisabledConnection(props: { conn: Connection }) {
  return (
    <div class="disabled-conn">
      <TypeIcon type={props.conn.type} />
      <p>"{props.conn.name}" is disabled.</p>
      <button class="primary" onClick={() => upsertConnection({ ...props.conn, enabled: true })}>Enable</button>
    </div>
  );
}

function tabConnection(tab: OpenTab): Connection | undefined {
  if (tab.kind === "note") return connectionById(tab.connectionId ?? "");
  if (tab.kind === "connection") return connectionById(tab.key.slice(5));
}

function EditorPane(props: { tab: OpenTab }) {
  // Restored tabs must not read files or contact servers before the first visit.
  const visited = createMemo<boolean>(previous => previous || state.activeTab === props.tab.key, false);
  const exists = () => !!tabConnection(props.tab);
  // Running work and cleanups of a view still read the connection after its removal, so the last value stays.
  const lastConn = createMemo<Connection | undefined>(previous => tabConnection(props.tab) ?? previous);
  const conn = () => lastConn()!;
  return (
    <div class={`editor-pane ${state.activeTab === props.tab.key ? "active" : ""}`}>
      <ViewBoundary name={props.tab.title}>
      <Show when={props.tab.kind === "connection" && visited() && exists()}>
        <Show when={conn().enabled !== false} fallback={<DisabledConnection conn={conn()} />}>
        <>
          <Show when={conn().type === "spark-history"}>
            <SparkConnectionView conn={conn()} tabKey={props.tab.key} active={state.activeTab === props.tab.key} />
          </Show>
          <Show when={conn().type === "flink"}><FlinkView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "spark-master"}><SparkMasterView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "yarn"}><YarnView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "hdfs"}><FileSystemView conn={conn()} service="hdfs" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "sftp"}><FileSystemView conn={conn()} service="sftp" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "local"}><FileSystemView conn={conn()} service="local" tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "hive" || conn().type === "glue"}><HiveView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "emr"}><EmrView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "kafka"}><KafkaView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={isObjectStore(conn().type)}><ObjectStoreView conn={conn()} tabKey={props.tab.key} /></Show>
          <Show when={conn().type === "zeppelin"}>
            <ZeppelinNotesView conn={conn()} tabKey={props.tab.key} />
          </Show>
        </>
        </Show>
      </Show>
      <Show when={props.tab.kind === "file" && visited()}>
        <FileView tabKey={props.tab.key} filePath={props.tab.filePath ?? ""} />
      </Show>
      <Show when={props.tab.kind === "settings"}>
        <SettingsView />
      </Show>
      <Show when={props.tab.kind === "note" && visited() && exists()}>
        <Show when={conn().enabled !== false} fallback={<DisabledConnection conn={conn()} />}>
          <ZeppelinView
            conn={conn()}
            noteId={props.tab.noteId ?? ""}
            tabKey={props.tab.key}
            active={state.activeTab === props.tab.key}
          />
        </Show>
      </Show>
      </ViewBoundary>
    </div>
  );
}

function tabTitle(tab: OpenTab): string {
  return tab.title;
}

function tabTooltip(tab: OpenTab): string {
  const place = tab.kind === "note" ? tabConnection(tab)?.name : tab.filePath;
  return place ? `${tabTitle(tab)}\n${place}` : tabTitle(tab);
}

function PanelButton(props: { mode: SidebarMode; label: string; children: JSX.Element }) {
  const active = () => state.sidebarVisible && sidebarMode() === props.mode;
  return (
    <button
      class={`rail-btn ${active() ? "active" : ""}`}
      title={props.label}
      aria-label={props.label}
      aria-pressed={active()}
      onClick={() => showSidebar(props.mode)}
    >
      {props.children}
    </button>
  );
}

export default function App() {
  const [fullscreen, setFullscreen] = createSignal(false);

  tellShellAboutTransfers();
  onMount(async () => {
    const listeners: (() => void)[] = [];
    let disposed = false;
    onCleanup(() => {
      disposed = true;
      listeners.forEach(off => off());
    });
    function attach(registration: Promise<() => void>) {
      void registration.then(off => {
        if (disposed) off();
        else listeners.push(off);
      }).catch(() => { /* not a tauri window (dev:mock) */ });
    }
    attach((async () => {
      const win = getCurrentWindow();
      const update = async () => setFullscreen(Boolean(await win.isFullscreen()));
      await update();
      return win.onResized(() => void update());
    })());
    attach(installFileDrop());
    attach(installDragOutFeedback());
    let closing = false;
    attach((async () => getCurrentWindow().onCloseRequested(async event => {
      if (closing || disposed) return event.preventDefault();
      closing = true;
      try {
        if (hasRunningTransfers() && !await stopTransfersBeforeQuit()) return event.preventDefault();
        const draftsSaved = window.dispatchEvent(new Event("central-data:flush-drafts", { cancelable: true }));
        const settingsSaved = await flushState().then(() => true, () => false);
        if (draftsSaved && settingsSaved) return;
        const discard = await confirmAtOnce({
          title: draftsSaved ? "Could not save connections and settings." : "Could not save all notebook drafts.",
          message: "Cancel to retry, or close without saving the latest changes.",
          confirmLabel: "Close without saving", danger: true,
        });
        if (!discard) event.preventDefault();
      } finally {
        closing = false;
      }
    }))());
    if (await loadState() === "invalid" && await confirmDialog({
      title: "The saved connections and settings are not readable.",
      message: "They are damaged, or a newer version of the app wrote them. The app can keep a backup and start with new settings. Cancel to change nothing.",
      confirmLabel: "Start with new settings",
    })) {
      await resetUnreadableState().catch(reportError);
    }
    if (disposed) return;
    deleteLeftPasswords();
    callSidecar("system.ping", {})
      .catch((e) => reportError(`Sidecar is not available: ${String(e)}`));
  });

  function startResize(e: PointerEvent) {
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      setState("toolWindowWidth", Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, ev.clientX - RAIL_WIDTH)));
    };
    const up = () => {
      saveState();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const tabDrag = createTabDrag();

  // A pane that moves in the DOM loses its scroll positions, so the panes do not follow the order of the tabs.
  const paneTabs = createMemo<OpenTab[]>((previous) => {
    const added = new Set(state.tabs);
    const kept = previous.filter((tab) => added.delete(tab));
    return [...kept, ...added];
  }, []);

  function onTabMouseDown(e: MouseEvent, key: string) {
    if (e.button === 1) { e.preventDefault(); closeTab(key); return; }
    tabDrag.start(e, key);
  }

  function onTabClick(key: string) {
    if (tabDrag.clickIsPartOfDrag()) return;
    activateTab(key);
  }

  function onTabListKeyDown(e: KeyboardEvent) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const pills = Array.from((e.currentTarget as HTMLElement).querySelectorAll(".tab-pill"));
    const i = pills.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.altKey && e.shiftKey) {
      moveTabElement(pills[i] as HTMLElement, state.tabs[i].key, e.key === "ArrowRight" ? i + 1 : i - 1);
      return;
    }
    const next = e.key === "ArrowRight"
      ? (i + 1) % pills.length
      : (i - 1 + pills.length) % pills.length;
    (pills[next] as HTMLElement).focus();
  }

  function closeOverlays() {
    setPaletteOpen(false);
    setFallbackMenu(null);
  }

  /** The browser selects the labels of the full window, so select only the text view with the cursor. */
  function selectAllText(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    e.preventDefault();
    const selection = getSelection();
    const anchor = selection?.anchorNode;
    const textView = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest(READ_ONLY_TEXT);
    if (textView) selection!.selectAllChildren(textView);
  }

  function onKeyDown(e: KeyboardEvent) {
    // An editor that handled the key marks the event. On a Mac, Control has the cursor keys of a text field.
    if (e.defaultPrevented || !(e.metaKey || (e.ctrlKey && !isMac))) return;
    const key = e.key.toLowerCase();
    if (key === "k") { e.preventDefault(); setPaletteOpen(true); return; }
    if (key === "f" && !e.shiftKey && !e.altKey) { e.preventDefault(); closeOverlays(); requestFind(state.activeTab); return; }
    if (key === "a" && !e.shiftKey && !e.altKey) { selectAllText(e); return; }
    if (key === "/") { e.preventDefault(); closeOverlays(); showShortcuts(); return; }
    if (key === ",") { e.preventDefault(); openSettingsTab(); return; }
    if (key === "=" || key === "+") { e.preventDefault(); stepUiScale(1); return; }
    if (key === "-") { e.preventDefault(); stepUiScale(-1); return; }
    if (key === "0") { e.preventDefault(); stepUiScale(0); return; }
    if (key === "b") { e.preventDefault(); toggleSidebar(); return; }
    if (key === "w") { e.preventDefault(); if (state.activeTab) closeTab(state.activeTab); return; }
    if (key === "t" && e.shiftKey) { e.preventDefault(); reopenTab(); return; }
    if (key === "r") { e.preventDefault(); if (state.activeTab) requestRefresh(state.activeTab); return; }
    if (e.key === "[") { e.preventDefault(); navBack(); return; }
    if (e.key === "]") { e.preventDefault(); navForward(); return; }
    const n = Number(e.key);
    if (n >= 1 && n <= 9) {
      const tab = state.tabs[n - 1];
      if (tab) { e.preventDefault(); activateTab(tab.key); }
    }
  }

  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", onContextMenu);
  });

  let tabList: HTMLDivElement | undefined;
  const showActiveTab = () => tabList?.querySelector('[aria-selected="true"]')
    ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  createEffect(on(() => [state.activeTab, state.sidebarVisible, state.toolWindowWidth], showActiveTab));
  onMount(() => {
    if (!tabList || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(showActiveTab);
    observer.observe(tabList);
    onCleanup(() => observer.disconnect());
  });
  onCleanup(() => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("contextmenu", onContextMenu);
  });

  function onContextMenu(e: MouseEvent) {
    if (e.defaultPrevented) return;
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, [contenteditable], .cm-editor")) return;
    if (import.meta.env.DEV && e.altKey) return;
    const items: MenuItem[] = [];
    const selection = window.getSelection()?.toString().trim();
    if (selection) items.push({ label: "Copy", accelerator: "CmdOrCtrl+C", onClick: () => copyOrReport(selection) });
    const block = el.closest("pre")?.textContent;
    if (block) items.push({ label: "Copy Shown Text", onClick: () => copyOrReport(block) });
    if (items.length > 0) items.push({ label: "", separator: true });
    if (el.closest(".titlebar, .rail")) {
      items.push(
        { label: "Add Connection…", onClick: () => requestAddConnection() },
        { label: "Search…", accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen(true) },
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", onClick: toggleSidebar },
        { label: "", separator: true },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", onClick: openSettingsTab },
      );
    } else {
      const key = state.activeTab;
      if (key) {
        items.push(
          { label: "Refresh", accelerator: "CmdOrCtrl+R", onClick: () => requestRefresh(key) },
          { label: "Close Tab", accelerator: "CmdOrCtrl+W", onClick: () => closeTab(key) },
          { label: "", separator: true },
        );
      }
      items.push(
        { label: "Search…", accelerator: "CmdOrCtrl+K", onClick: () => setPaletteOpen(true) },
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", onClick: toggleSidebar },
      );
    }
    openContextMenu(e, items);
  }

  function tabMenuItems(tab: OpenTab, element: HTMLElement): MenuItem[] {
    const index = state.tabs.findIndex((t) => t.key === tab.key);
    return [
      { label: "Close", accelerator: "CmdOrCtrl+W", onClick: () => closeTab(tab.key) },
      { label: "Close Others", onClick: () => closeOtherTabs(tab.key) },
      { label: "Close Tabs to the Right",
        disabled: index < 0 || index === state.tabs.length - 1,
        onClick: () => closeTabsToRight(tab.key) },
      { label: "", separator: true },
      { label: "Move Left", disabled: index <= 0, onClick: () => moveTabElement(element, tab.key, index - 1) },
      { label: "Move Right",
        disabled: index < 0 || index === state.tabs.length - 1,
        onClick: () => moveTabElement(element, tab.key, index + 1) },
      { label: "", separator: true },
      { label: "Close All", onClick: closeAllTabs },
      { label: "Reopen Closed Tab", accelerator: "Shift+CmdOrCtrl+T", onClick: reopenTab },
    ];
  }

  const activeTab = () => state.tabs.find((t) => t.key === state.activeTab);
  const activeConn = () => {
    const tab = activeTab();
    return tab && tabConnection(tab);
  };
  const showsService = () => activeTab()?.kind === "connection" && breadcrumbTrail().length === 0;
  const serverAddress = (conn: Connection) => {
    const address = shortAddress(conn);
    // The trail of an object store starts with the bucket, which is also its address.
    return address === breadcrumbTrail()[0]?.label ? "" : address;
  };
  const hasZeppelin = () => state.connections.some((c) => (c as { type?: string }).type === "zeppelin");

  return (
    <div class="shell">
      <div class={`titlebar ${fullscreen() ? "fullscreen" : ""}`} data-tauri-drag-region="deep"
        style={{ "--explorer-w": state.sidebarVisible ? `${state.toolWindowWidth}px` : undefined }}>
        <div class="titlebar-left">
          <button class="icon-btn" title="Sidebar (⌘B)" onClick={toggleSidebar}><PanelLeft /></button>
          <button class="icon-btn" title="Back (⌘[)" disabled={state.backStack.length === 0} onClick={navBack}>
            <ChevronLeftIcon />
          </button>
          <button class="icon-btn" title="Forward (⌘])" disabled={state.forwardStack.length === 0} onClick={navForward}>
            <ChevronRightIcon />
          </button>
        </div>
        <div ref={tabList} class="titlebar-tabs" role="tablist" onKeyDown={onTabListKeyDown}>
          <For each={state.tabs}>
            {(tab) => (
              <div
                role="tab"
                tabindex={state.activeTab === tab.key ? 0 : -1}
                aria-selected={state.activeTab === tab.key}
                class={`tab-pill ${state.activeTab === tab.key ? "active" : ""} ${tabDrag.draggedKey() === tab.key ? "dragging" : ""}`}
                title={tabTooltip(tab)}
                onClick={() => onTabClick(tab.key)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activateTab(tab.key); } }}
                onMouseDown={(e) => onTabMouseDown(e, tab.key)}
                // A native drag of the icon image stops the mouse events.
                onDragStart={(e) => e.preventDefault()}
                onContextMenu={(e) => openContextMenu(e, tabMenuItems(tab, e.currentTarget))}
              >
                {tab.kind === "settings" ? <SettingsIcon size={14} /> : <TypeIcon type={tab.connectionType} />}
                <span class="pill-title">{tabTitle(tab)}</span>
                <button class="pill-close" aria-label="Close tab" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}>
                  <X size={11} />
                </button>
              </div>
            )}
          </For>
        </div>
        <button class="icon-btn new-tab" title="Open (⌘K)" onClick={() => setPaletteOpen(true)}><Plus /></button>
        <div class="titlebar-right">
          <button class="search-pill" onClick={() => setPaletteOpen(true)}>
            <Search size={12} /> Search <span class="kbd">⌘K</span>
          </button>
        </div>
      </div>
      <div class="shell-body">
        <div class="rail">
          <PanelButton mode="connections" label="Explorer"><Compass /></PanelButton>
          <Show when={hasZeppelin()}>
            <PanelButton mode="notebooks" label="Notebooks"><NotebookPen /></PanelButton>
            <PanelButton mode="databases" label="Databases"><Database /></PanelButton>
          </Show>
          <div class="rail-spacer" />
          <button class="rail-btn" title="Settings" aria-label="Settings" onClick={openSettingsTab}><SettingsIcon /></button>
          <button class="rail-btn" title="Help" aria-label="Help" onClick={(e) => {
            const { right, bottom } = e.currentTarget.getBoundingClientRect();
            setFallbackMenu({ x: right, y: bottom, items: [
              { label: "Keyboard Shortcuts", accelerator: "CmdOrCtrl+/", onClick: showShortcuts },
              { label: "User Guide", onClick: () => void openLink(README_URL) },
            ] });
          }}><CircleHelp /></button>
        </div>
        <Show when={state.sidebarVisible}>
          <div class="explorer" style={{ width: `${state.toolWindowWidth}px` }}>
            <Show when={sidebarMode() === "databases"} fallback={<ToolWindow />}><DatabaseWindow /></Show>
          </div>
          <div class="splitter v" onPointerDown={startResize} />
        </Show>
        <div class="main">
          <Show when={activeTab()}>
            <div class="content-header">
              <div class="breadcrumb">
                <Show when={activeConn()} fallback={
                  <Show when={activeTab()}>
                    {(t) => (
                      <span class="crumb">
                        {t().kind === "settings" ? <SettingsIcon size={14} /> : <TypeIcon type={t().connectionType} />} {tabTitle(t())}
                      </span>
                    )}
                  </Show>
                }>
                  {(c) => (
                    <>
                      <span class="crumb"><TypeIcon type={c().type} /> {c().name}</span>
                      <Show when={showsService()}><span class="crumb-service">{CONNECTION_TYPE_LABELS[c().type]}</span></Show>
                      <Show when={serverAddress(c())}>{(address) => <span class="crumb-address" title={address()}>{address()}</span>}</Show>
                    </>
                  )}
                </Show>
                <BreadcrumbTrail />
              </div>
              <div class="content-actions">{headerActions()}</div>
            </div>
          </Show>
          <div class="editor-area">
            <For each={paneTabs()}>{(tab) => <EditorPane tab={tab} />}</For>
            <Show when={state.tabs.length === 0}>
              <ViewBoundary name="Home"><HomeView /></ViewBoundary>
            </Show>
          </div>
        </div>
      </div>
      <StatusBar />
      <CommandPalette />
      <ShortcutsDialog />
      <DialogHost />
      <Show when={fallbackMenu()}>
        {(m) => (
          <PopupMenu x={m().x} y={m().y} items={m().items} onClose={() => setFallbackMenu(null)} />
        )}
      </Show>
    </div>
  );
}
