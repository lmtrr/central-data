import { createEffect, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import Bell from "lucide-solid/icons/bell";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleX from "lucide-solid/icons/circle-x";
import Copy from "lucide-solid/icons/copy";
import Info from "lucide-solid/icons/info";
import X from "lucide-solid/icons/x";
import { tabStatus } from "../breadcrumb";
import { copyOrReport } from "../clipboard";
import { formatTime } from "../format";
import { closeOnEscape } from "./escape";
import { returnFocusOnClose } from "./focus";
import {
  acknowledgeAllMessages, acknowledgeMessage, clearMessages, currentMessage, loading, messages, removeMessage, stopTask,
  taskLabel, tasks, unreadErrorCount, type MessageKind, type Task,
} from "../status";

const LOADING_LABEL = "Loading…";
const ICON_SIZE = 13;
const DISMISS_ICON_SIZE = 12;
// A view that loads faster than this delay shows no loading indicator.
const LOADING_DELAY_MS = 300;
// The notification panel is in the status bar. A click in the status bar does not close the panel.
const PANEL_OWNER = ".status-bar";

const KIND_ICONS: Record<MessageKind, typeof Info> = {
  error: CircleX,
  success: CircleCheck,
  info: Info,
};

function toPercent(progress: number | undefined): number | undefined {
  if (progress === undefined) return undefined;
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

function KindIcon(props: { kind: MessageKind }) {
  return (
    <span class={`status-icon ${props.kind}`}>
      <Dynamic component={KIND_ICONS[props.kind]} size={ICON_SIZE} />
    </span>
  );
}

function Progress(props: { label: string; progress: number | undefined }) {
  const percent = () => toPercent(props.progress);
  return (
    <>
      <span
        class="progress-bar"
        classList={{ indeterminate: percent() === undefined }}
        role="progressbar"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent()}
      >
        <span class="fill" style={{ width: percent() === undefined ? undefined : `${percent()}%` }} />
      </span>
      <Show when={percent() !== undefined}><span class="sb-count">{percent()}%</span></Show>
    </>
  );
}

function StopButton(props: { task: Task }) {
  return (
    <Show when={props.task.stop}>
      <button
        class="sb-btn sb-dismiss"
        title="Stop"
        aria-label={`Stop: ${props.task.label}`}
        disabled={props.task.stopping}
        onClick={() => stopTask(props.task.id)}
      >
        <X size={DISMISS_ICON_SIZE} />
      </button>
    </Show>
  );
}

function NotificationPanel(props: { onClose: () => void }) {
  const newestFirst = () => [...messages()].reverse();

  function onMouseDown(e: MouseEvent) {
    if (!(e.target as Element).closest(PANEL_OWNER)) props.onClose();
  }

  let panel: HTMLDivElement | undefined;
  returnFocusOnClose();
  closeOnEscape(() => panel, () => props.onClose());

  // The user reads the messages in the panel. The status bar does not show them again.
  onMount(() => {
    panel?.focus();
    acknowledgeAllMessages();
    window.addEventListener("mousedown", onMouseDown);
  });
  onCleanup(() => {
    acknowledgeAllMessages();
    window.removeEventListener("mousedown", onMouseDown);
  });

  return (
    <div ref={panel} class="status-panel" role="dialog" aria-label="Notifications" tabIndex={-1}>
      <div class="sp-header">
        <span class="sp-title">Notifications</span>
        <button class="sb-btn" disabled={messages().length === 0} onClick={clearMessages}>Clear all</button>
      </div>
      <Show when={tasks().length > 0}>
        <div class="sp-tasks">
          <Index each={tasks()}>
            {(task) => (
              <div class="sp-task">
                <span class="sb-text" title={taskLabel(task())}>{taskLabel(task())}</span>
                <Progress label={taskLabel(task())} progress={task().progress} />
                <StopButton task={task()} />
              </div>
            )}
          </Index>
        </div>
      </Show>
      <div class="sp-list">
        <For each={newestFirst()} fallback={<div class="sp-empty">No notifications</div>}>
          {(message) => (
            <div class="sp-msg">
              <KindIcon kind={message.kind} />
              <div class="sp-body">
                <div class="sp-text">{message.text}</div>
                <div class="sp-time">{formatTime(message.at)}</div>
              </div>
              <button class="icon-btn" title="Copy" onClick={() => copyOrReport(message.text)}><Copy /></button>
              <button class="icon-btn" title="Remove" onClick={() => removeMessage(message.id)}><X /></button>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

export default function StatusBar() {
  const [panelOpen, setPanelOpen] = createSignal(false);
  const togglePanel = () => setPanelOpen(!panelOpen());
  const task = () => tasks().at(-1);
  const otherTaskCount = () => tasks().length - 1;
  const activityLabel = () => {
    const newest = task();
    return newest ? taskLabel(newest) : LOADING_LABEL;
  };
  const [loadingShown, setLoadingShown] = createSignal(false);

  createEffect(() => {
    if (!loading()) { setLoadingShown(false); return; }
    const timer = setTimeout(() => setLoadingShown(true), LOADING_DELAY_MS);
    onCleanup(() => clearTimeout(timer));
  });

  return (
    <footer class="status-bar">
      <div class="sb-message" role="status">
        <Show when={currentMessage()} keyed>
          {(message) => (
            <div class="sb-current">
              <button class="sb-btn" title={message.text} onClick={togglePanel}>
                <KindIcon kind={message.kind} />
                <span class="sb-text">{message.text}</span>
              </button>
              <button class="sb-btn sb-dismiss" title="Dismiss" onClick={() => acknowledgeMessage(message.id)}>
                <X size={DISMISS_ICON_SIZE} />
              </button>
            </div>
          )}
        </Show>
      </div>
      {tabStatus()}
      <Show when={task() || loadingShown()}>
        <button class="sb-btn sb-activity" title={activityLabel()} onClick={togglePanel}>
          <span class="sb-text">{activityLabel()}</span>
          <Progress label={activityLabel()} progress={task()?.progress} />
          <Show when={otherTaskCount() > 0}><span class="sb-count">+{otherTaskCount()}</span></Show>
        </button>
      </Show>
      <Show when={task()}>{(newest) => <StopButton task={newest()} />}</Show>
      <button class="sb-btn sb-bell" title="Notifications" aria-expanded={panelOpen()} onClick={togglePanel}>
        <Bell size={ICON_SIZE} />
        <Show when={unreadErrorCount() > 0}><span class="sb-badge">{unreadErrorCount()}</span></Show>
      </button>
      <Show when={panelOpen()}><NotificationPanel onClose={() => setPanelOpen(false)} /></Show>
    </footer>
  );
}
