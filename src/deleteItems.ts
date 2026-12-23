import { confirmDialog } from "./dialogs";
import { reportOutcome, transferFiles } from "./folderTransfer";
import { counted } from "./format";
import { endTask, startTask } from "./status";
import { createTransferRunner, type TransferCall } from "./transfer";
import { queryClient } from "./views/spark/query";

const MAX_SHOWN_NAMES = 5;

interface Deletion {
  items: { name: string; call: TransferCall; onDeleted?: () => void }[];
  /** The warnings after "The app deletes this selection". */
  note: string;
  connectionId: string;
  /** The list that loads again after the delete. */
  listMethod: string;
}

function shownNames(names: string[]): string {
  const more = names.length - MAX_SHOWN_NAMES;
  return [...names.slice(0, MAX_SHOWN_NAMES), ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
}

/** Deletes the items one after the other after one confirmation. */
export async function deleteItems({ items, note, connectionId, listMethod }: Deletion): Promise<void> {
  const subject = counted(items.length, "item");
  const confirmed = await confirmDialog({
    title: `Delete ${subject}?`,
    message: `${shownNames(items.map(({ name }) => name))}\n\nThe app deletes this selection ${note}`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  const label = `Deleting ${subject}…`;
  const runner = createTransferRunner();
  const task = startTask(label, undefined, runner.stop);
  try {
    const files = items.map(({ name, call, onDeleted }) => ({ relativePath: [name], call, onDeleted }));
    const outcome = await transferFiles({
      files, label, runner, task, callOf: ({ call }) => call, parallel: 1, doneWord: "deleted",
      onComplete: ({ onDeleted }) => onDeleted?.(),
    });
    const done = `Deleted ${counted(outcome.complete, "item")}`;
    reportOutcome({ action: "delete", subject, count: items.length, done, note: "" }, outcome);
  } finally {
    endTask(task);
    void queryClient.invalidateQueries({ queryKey: [connectionId, listMethod] });
  }
}
