import { createEffect, For, on, onCleanup, onMount } from "solid-js";
import ChevronLeftIcon from "lucide-solid/icons/chevron-left";
import ChevronRightIcon from "lucide-solid/icons/chevron-right";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import Search from "lucide-solid/icons/search";
import SettingsIcon from "lucide-solid/icons/settings";
import X from "lucide-solid/icons/x";
import { setPaletteOpen } from "../components/CommandPalette";
import TypeIcon from "../components/TypeIcon";
import { createTabDrag, moveTabElement } from "../components/tabDrag";
import { openContextMenu } from "../contextmenu";
import { toggleSidebar } from "../sidebar";
import { state } from "../store";
import { activateTab, closeTab, navBack, navForward } from "../tabs";
import { tabMenuItems } from "./menus";
import { tabTooltip } from "./tabInfo";

function TabList() {
  const tabDrag = createTabDrag();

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

  return (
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
            <span class="pill-title">{tab.title}</span>
            <button class="pill-close" aria-label="Close tab" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}>
              <X size={11} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}

export default function TitleBar(props: { fullscreen: boolean }) {
  return (
    <header class={`titlebar ${props.fullscreen ? "fullscreen" : ""}`} data-tauri-drag-region="deep"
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
      <TabList />
      <button class="icon-btn new-tab" title="Open (⌘K)" onClick={() => setPaletteOpen(true)}><Plus /></button>
      <div class="titlebar-right">
        <button class="search-pill" onClick={() => setPaletteOpen(true)}>
          <Search size={12} /> Search <span class="kbd">⌘K</span>
        </button>
      </div>
    </header>
  );
}
