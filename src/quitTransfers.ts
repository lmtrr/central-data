import { confirmAtOnce, dismissDialogs } from "./dialogs";
import { stopTask, tasks } from "./status";

const MAX_WAIT_MS = 10_000;
const CHECK_MS = 50;

const runningTransfers = () => tasks().filter((task) => task.stop);
export const hasRunningTransfers = (): boolean => runningTransfers().length > 0;

// The sidecar removes the partial file of a stopped transfer before the transfer ends.
async function transfersEnded(): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS;
  while (hasRunningTransfers() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  }
}

/** Stops the transfers after a confirmation. The result is false when the user keeps the app open. */
export async function stopTransfersBeforeQuit(): Promise<boolean> {
  const count = runningTransfers().length;
  const confirmed = await confirmAtOnce({
    title: "Transfers are not complete.",
    message: count === 1
      ? "1 transfer is running. If you quit, the app stops it."
      : `${count} transfers are running. If you quit, the app stops them.`,
    confirmLabel: "Stop and quit",
    danger: true,
  });
  if (!confirmed) return false;
  runningTransfers().forEach(({ id }) => stopTask(id));
  // An upload that asks about a replacement ends only after an answer.
  dismissDialogs();
  await transfersEnded();
  return true;
}
