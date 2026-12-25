import { reportError } from "../../status";
import { applyLiveEvent, type LiveEvent } from "../../zeppelin/live";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { Notebook } from "./notebook";

const ORDER_EVENTS: ReadonlySet<LiveEvent["op"]> = new Set(["PARAGRAPH_ADDED", "PARAGRAPH_REMOVED", "PARAGRAPH_MOVED"]);

function placedAt(cells: ZeppelinParagraph[], pid: string, index: number): ZeppelinParagraph[] {
  return applyLiveEvent(cells, { op: "PARAGRAPH_MOVED", data: { id: pid, index } }, () => false);
}

function inOrderOf(cells: ZeppelinParagraph[], order: { id: string }[]): ZeppelinParagraph[] {
  const places = new Map(order.map(({ id }, i) => [id, i]));
  const place = (p: ZeppelinParagraph) => places.get(p.id) ?? places.size;
  return cells.toSorted((a, b) => place(a) - place(b));
}

/** Moves cells. The screen shows a move at once. When all moves have an answer, it shows the order of the server. */
export function createCellMoves({ noteId, api, note, setNote, cells, reload, isDisposed, dropOlderReads }: Notebook) {
  let waiting = 0;
  let last: Promise<void> = Promise.resolve();
  // The order of the server while moves wait, from the answers and the live events.
  let serverCells: ZeppelinParagraph[] = [];
  let hasNoteSinceSend = false;

  async function send(pid: string, index: number) {
    hasNoteSinceSend = false;
    try {
      await api("zeppelin.paragraph.move", { noteId, paragraphId: pid, index });
      if (!hasNoteSinceSend) serverCells = placedAt(serverCells, pid, index);
    } catch (e) {
      reportError(e);
    }
  }

  async function move(pid: string, delta: number) {
    const n = note();
    if (!n) return;
    const target = n.paragraphs.findIndex((p) => p.id === pid) + delta;
    if (target < 0 || target >= n.paragraphs.length) return;
    if (!waiting) serverCells = n.paragraphs;
    setNote({ ...n, paragraphs: placedAt(n.paragraphs, pid, target) });
    // A read that started before the move has the old order.
    dropOlderReads();
    // The sidecar runs requests at the same time, so a later move could arrive at the server first.
    last = waiting ? last.then(() => send(pid, target)) : send(pid, target);
    waiting++;
    await last;
    waiting--;
    if (waiting || isDisposed()) return;
    setNote(current => current && { ...current, paragraphs: inOrderOf(current.paragraphs, serverCells) });
    reload();
  }

  /** The screen keeps the order of the user while moves wait. */
  function observe(event: LiveEvent) {
    if (!waiting) return;
    if (event.op === "NOTE" && event.data.note) {
      serverCells = event.data.note.paragraphs;
      hasNoteSinceSend = true;
    } else if (ORDER_EVENTS.has(event.op)) serverCells = applyLiveEvent(serverCells, event, () => false);
  }

  return {
    move,
    observe,
    isMoving: () => waiting > 0,
    /** While moves wait, the order from the server is too old. */
    inLocalOrder: (server: ZeppelinParagraph[]) => waiting ? inOrderOf(server, cells()) : server,
  };
}
