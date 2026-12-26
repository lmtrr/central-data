import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { setFallbackMenu, fallbackMenu } from "./contextmenu";
import CommandPalette from "./components/CommandPalette";
import DialogHost from "./components/DialogHost";
import PopupMenu from "./components/PopupMenu";
import ShortcutsDialog from "./components/ShortcutsDialog";
import StatusBar from "./components/StatusBar";
import ViewBoundary from "./components/ViewBoundary";
import type { OpenTab } from "./openTab";
import { state } from "./store";
import HomeView from "./views/HomeView";
import ContentHeader from "./app/ContentHeader";
import EditorPane from "./app/EditorPane";
import { startApp } from "./app/lifecycle";
import { openGeneralMenu } from "./app/menus";
import { onShortcut } from "./app/shortcuts";
import SidebarPanel from "./app/SidebarPanel";
import SideRail from "./app/SideRail";
import TitleBar from "./app/TitleBar";

export default function App() {
  const [fullscreen, setFullscreen] = createSignal(false);
  startApp(setFullscreen);

  // A pane that moves in the DOM loses its scroll positions, so the panes do not follow the order of the tabs.
  const paneTabs = createMemo<OpenTab[]>((previous) => {
    const added = new Set(state.tabs);
    const kept = previous.filter((tab) => added.delete(tab));
    return [...kept, ...added];
  }, []);

  onMount(() => {
    window.addEventListener("keydown", onShortcut);
    window.addEventListener("contextmenu", openGeneralMenu);
  });

  onCleanup(() => {
    window.removeEventListener("keydown", onShortcut);
    window.removeEventListener("contextmenu", openGeneralMenu);
  });

  return (
    <div class="shell">
      <TitleBar fullscreen={fullscreen()} />
      <div class="shell-body">
        <SideRail />
        <SidebarPanel />
        <main class="main">
          <ContentHeader />
          <div class="editor-area">
            <For each={paneTabs()}>{(tab) => <EditorPane tab={tab} />}</For>
            <Show when={state.tabs.length === 0}>
              <ViewBoundary name="Home"><HomeView /></ViewBoundary>
            </Show>
          </div>
        </main>
      </div>
      <StatusBar />
      <CommandPalette />
      <ShortcutsDialog />
      <DialogHost />
      <Show when={fallbackMenu()}>
        {(m) => (
          <PopupMenu {...m()} onClose={() => setFallbackMenu(null)} />
        )}
      </Show>
    </div>
  );
}
