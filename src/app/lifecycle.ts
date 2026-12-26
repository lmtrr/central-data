import { onCleanup, onMount } from "solid-js";
import { getCurrentWindow, type CloseRequestedEvent } from "@tauri-apps/api/window";
import { deleteLeftPasswords } from "../connections/passwordRemoval";
import { confirmAtOnce, confirmDialog } from "../dialogs";
import { installFileDrop } from "../dragdrop";
import { installDragOutFeedback } from "../dragout";
import { hasRunningTransfers, stopTransfersBeforeQuit, tellShellAboutTransfers } from "../quitTransfers";
import { callSidecar } from "../sidecar";
import { reportError } from "../status";
import { flushState, loadState, resetUnreadableState } from "../store";

type Unlisten = () => void;

/** The result is false when the user keeps the window open. */
async function saveBeforeClose(): Promise<boolean> {
  if (hasRunningTransfers() && !await stopTransfersBeforeQuit()) return false;
  const draftsSaved = window.dispatchEvent(new Event("central-data:flush-drafts", { cancelable: true }));
  const settingsSaved = await flushState().then(() => true, () => false);
  if (draftsSaved && settingsSaved) return true;
  return confirmAtOnce({
    title: draftsSaved ? "Could not save connections and settings." : "Could not save all notebook drafts.",
    message: "Cancel to retry, or close without saving the latest changes.",
    confirmLabel: "Close without saving", danger: true,
  });
}

async function watchFullscreen(setFullscreen: (value: boolean) => void): Promise<Unlisten> {
  const win = getCurrentWindow();
  const update = async () => { setFullscreen(Boolean(await win.isFullscreen())); };
  await update();
  return win.onResized(() => void update());
}

async function watchClose(isDisposed: () => boolean): Promise<Unlisten> {
  let closing = false;
  return getCurrentWindow().onCloseRequested(async (event: CloseRequestedEvent) => {
    if (closing || isDisposed()) return event.preventDefault();
    closing = true;
    try {
      if (!await saveBeforeClose()) event.preventDefault();
    } finally {
      closing = false;
    }
  });
}

async function loadSavedState(): Promise<void> {
  if (await loadState() !== "invalid") return;
  const startsNew = await confirmDialog({
    title: "The saved connections and settings are not readable.",
    message: "They are damaged, or a newer version of the app wrote them. The app can keep a backup and start with new settings. Cancel to change nothing.",
    confirmLabel: "Start with new settings",
  });
  if (startsNew) await resetUnreadableState().catch(reportError);
}

/** Connects the app to its window, loads the saved state and starts the sidecar. */
export function startApp(setFullscreen: (value: boolean) => void): void {
  const listeners: Unlisten[] = [];
  let disposed = false;

  function attach(registration: Promise<Unlisten>) {
    void registration.then((off) => {
      if (disposed) off();
      else listeners.push(off);
    }).catch(() => { /* not a tauri window (dev:mock) */ });
  }

  tellShellAboutTransfers();
  onCleanup(() => {
    disposed = true;
    listeners.forEach((off) => off());
  });
  onMount(async () => {
    attach(watchFullscreen(setFullscreen));
    attach(installFileDrop());
    attach(installDragOutFeedback());
    attach(watchClose(() => disposed));
    await loadSavedState();
    if (disposed) return;
    deleteLeftPasswords();
    callSidecar("system.ping", {})
      .catch((e) => reportError(`The background service of the app does not work: ${String(e)}`));
  });
}
