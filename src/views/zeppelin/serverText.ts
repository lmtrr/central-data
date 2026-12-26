import { reportInfo } from "../../status";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";

/** Without a live connection, the app does not know the changes of other clients. */
export function createServerTextCheck(notebook: Notebook, edits: ReturnType<typeof createCellEdits>) {
  const { noteId, api, cell: cellById, select, session, isDisposed } = notebook;

  async function showsServerText(read: () => Promise<ZeppelinParagraph[]>, changedDuringRead: string) {
    if (session()) return true;
    const atStart = edits.snapshot();
    const changed = (await read()).filter(cell => cellById(cell.id) && (cellById(cell.id)!.text ?? "") !== (cell.text ?? ""));
    if (isDisposed()) return false;
    if (!changed.length) return true;
    // The answer can be older than an edit that the app saved during the read.
    const unseen = changed.filter(cell => edits.isSameAs(atStart, cell.id));
    if (!unseen.length) {
      reportInfo(changedDuringRead);
      return false;
    }
    unseen.forEach(edits.takeUnseenText);
    select(unseen[0].id);
    reportInfo("Another client changed the cell. Check the code and run it again.");
    return false;
  }

  async function readCell(pid: string) {
    const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });
    return cell?.id === pid ? [cell] : [];
  }

  return {
    ofCells: showsServerText,
    ofCell: (pid: string, changedDuringRead: string) => showsServerText(() => readCell(pid), changedDuringRead),
  };
}

export type ServerTextCheck = ReturnType<typeof createServerTextCheck>;
