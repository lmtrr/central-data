import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Clock from "lucide-solid/icons/clock";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ExternalLink from "lucide-solid/icons/external-link";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { openLink } from "../links";
import { onRefreshRequest } from "../refresh";
import {
  AUTO_REFRESH_CHOICES, autoRefreshSeconds, invalidateConnection, setAutoRefreshSeconds, startAutoRefresh,
} from "../views/spark/query";
import PopupMenu from "./PopupMenu";

function MonitorActions(props: { connId: string; url: string }) {
  const [seconds, setSeconds] = createSignal(autoRefreshSeconds(props.connId));
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const refresh = () => void invalidateConnection(props.connId);
  startAutoRefresh(seconds, refresh);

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
      <button class="icon-btn" title="Open in browser" onClick={() => void openLink(props.url)}><ExternalLink /></button>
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

/** Puts the refresh buttons and the link to the web page of a server in the header of a tab. */
export function useMonitorActions(tabKey: string, connId: () => string, url: () => string): void {
  onCleanup(onRefreshRequest(tabKey, () => void invalidateConnection(connId())));
  createEffect(() => registerHeaderActions(tabKey, <MonitorActions connId={connId()} url={url()} />));
  onCleanup(() => unregisterHeaderChrome(tabKey));
}
