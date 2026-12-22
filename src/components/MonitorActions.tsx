import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Clock from "lucide-solid/icons/clock";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ExternalLink from "lucide-solid/icons/external-link";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { openLink } from "../links";
import { onRefreshRequest } from "../refresh";
import {
  AUTO_REFRESH_CHOICES, autoRefreshConnection, autoRefreshSeconds, invalidateConnection, setAutoRefreshSeconds, startAutoRefresh,
} from "../views/spark/query";
import PopupMenu from "./PopupMenu";

function MonitorActions(props: { connId: string; openPage?: () => void }) {
  const [seconds, setSeconds] = createSignal(autoRefreshSeconds(props.connId));
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const refresh = () => void invalidateConnection(props.connId);
  startAutoRefresh(seconds, () => autoRefreshConnection(props.connId));

  function openMenu(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <>
      <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>
      <button class="icon-btn labeled" title="Auto-refresh" onClick={(e) => openMenu(e.currentTarget)}>
        <Clock size={14} />
        <span>{seconds() === 0 ? "Auto-refresh: Off" : `Every ${seconds()} s`}</span>
        <ChevronDown size={12} />
      </button>
      <Show when={props.openPage}>
        <button class="icon-btn" title="Open in browser" onClick={() => props.openPage?.()}><ExternalLink /></button>
      </Show>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={AUTO_REFRESH_CHOICES.map((choice) => ({
              label: choice.label,
              checked: seconds() === choice.seconds,
              onClick: () => { setSeconds(choice.seconds); setAutoRefreshSeconds(props.connId, choice.seconds); },
            }))}
          />
        )}
      </Show>
    </>
  );
}

/** Puts the refresh buttons in the header of a tab, with a link to the web page of the server if it has one. */
export function useMonitorActions(tabKey: string, connId: () => string, url?: () => string): void {
  const openPage = url && (() => void openLink(url()));
  onCleanup(onRefreshRequest(tabKey, () => void invalidateConnection(connId())));
  createEffect(() => registerHeaderActions(tabKey, <MonitorActions connId={connId()} openPage={openPage} />));
  onCleanup(() => unregisterHeaderChrome(tabKey));
}
