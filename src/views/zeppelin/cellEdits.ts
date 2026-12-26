import { onCleanup } from "solid-js";
import { errorText } from "../../errorText";
import { reportError } from "../../status";
import { setting } from "../../store";
import { content, notebookDrafts, same } from "../../zeppelin/drafts";
import { reconcileNote, sameRevs, takeServerText, type ParagraphRevState } from "../../zeppelin/serverCopy";
import { trackSave } from "../../zeppelin/runningSaves";
import { createSaveQueue } from "../../zeppelin/saveQueue";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { createDraftChoices } from "./draftChoices";
import type { Notebook } from "./notebook";
import { createReplacedCopies } from "./replacedCopies";
import { createRevisions, revsAt, type RevSnapshot } from "./revisions";

const TITLE_DEBOUNCE_MS = 800;

/**
 * The edits of the titles and the code: their saves, their local drafts, and the conflicts with the server copy.
 * @param historyKey The setting that keeps the old versions of the cells on this device.
 */
export function createCellEdits(notebook: Notebook, historyKey: string) {
  const { connectionId, noteId, tabKey, api, ids, cells, cell, editor, patchCell, handleError, isDisposed } = notebook;
  const revisions = createRevisions();
  const { rev, savedRev, revs, isSaved } = revisions;
  const pendingSaves = new Set<string>();
  const saveQueues = new Map<string, () => Promise<void>>();
  const titleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const replacedCopies = createReplacedCopies(ids);
  const verifying = new Set<string>();
  const runRequests = new Map<string, Promise<unknown>>();
  const drafts = notebookDrafts(connectionId, noteId, reportError, (pid, copy) => {
    revisions.markSaved(pid);
    patchCell({ id: pid, ...copy });
  });
  onCleanup(() => { for (const pid of [...titleTimers.keys()]) void flushTitle(pid); });

  const readCell = (pid: string) => api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });

  function dropTitleTimer(pid: string) {
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
  }

  function editTitle(pid: string, title: string) {
    const edited = cell(pid);
    if (edited) drafts.edit(edited, { title });
    revisions.bump(pid);
    patchCell({ id: pid, title });
    clearTimeout(titleTimers.get(pid));
    titleTimers.set(pid, setTimeout(() => void flushTitle(pid), TITLE_DEBOUNCE_MS));
  }

  function flushTitle(pid: string): Promise<void> {
    if (!titleTimers.has(pid)) return Promise.resolve();
    dropTitleTimer(pid);
    return save(pid);
  }

  function editText(pid: string, text: string): Promise<void> {
    const edited = cell(pid);
    if (edited) drafts.edit(edited, { text });
    revisions.bump(pid);
    patchCell({ id: pid, text });
    return save(pid);
  }

  // The title and the text go out in one request. A queue for each paragraph keeps the requests in order.
  function save(pid: string): Promise<void> {
    let request = saveQueues.get(pid);
    if (!request) {
      request = createSaveQueue(() => send(pid));
      saveQueues.set(pid, request);
    }
    return trackSave(connectionId, request());
  }

  /** Zeppelin runs the text that it has, so a newer text must not arrive before the run request. */
  function saveAfter(pid: string, runRequest: Promise<unknown>) {
    runRequests.set(pid, runRequest);
    const end = () => { if (runRequests.get(pid) === runRequest) runRequests.delete(pid); };
    void runRequest.then(end, end);
  }

  async function send(pid: string) {
    if (runRequests.has(pid)) await runRequests.get(pid)!.catch(() => undefined);
    const p = cells().find((x) => x.id === pid);
    if (!p || drafts.reviews().has(pid) || isSaved(pid)) return;
    const sentRev = rev(pid);
    const pending = drafts.sending(p);
    if (!pending) {
      revisions.markSaved(pid, sentRev);
      return;
    }
    const { expected, local } = pending;
    if (local.text !== (p.text ?? "")) {
      const open = editor(pid);
      if (open?.text() === local.text) open.replace(local.text);
      patchCell({ id: pid, text: local.text });
    }
    pendingSaves.add(pid);
    let failure: string | undefined;
    try {
      const result = await api<{ saved?: boolean; conflict?: ZeppelinParagraph } | null>("zeppelin.paragraph.update", {
        noteId, paragraphId: pid, ...local, expected,
      });
      if (result?.saved === false) {
        if (result.conflict?.id !== pid) throw new Error("Cannot verify the server copy.");
        drafts.observe(result.conflict);
        // The conflict was only with an own save that got no answer.
        if (!drafts.reviews().has(pid)) void save(pid);
        return;
      }
      revisions.markSaved(pid, sentRev);
      if (!same(expected, local)) replacedCopies.remember(pid, expected, local);
      if (setting(historyKey, false)) {
        const version = { ...expected, replacedAt: Date.now() };
        void import("../../zeppelin/history").then(h => h.archiveRevision(tabKey, pid, version)).catch(reportError);
      }
    } catch (e) {
      failure = errorText(e);
      if (handleError(pid, e)) return;
      reportError(e);
    } finally {
      pendingSaves.delete(pid);
      drafts.settled(pid, savedRev(pid) === sentRev, failure);
      if (failure !== undefined && !isDisposed()) void verifyServerText(pid);
    }
  }

  /** Gives true when the server has the text of the editor. */
  async function flush(pid: string) {
    if (drafts.reviews().has(pid)) return false;
    const before = rev(pid);
    dropTitleTimer(pid);
    await editor(pid)?.flush();
    if (before === rev(pid) && !isSaved(pid)) await save(pid);
    return !drafts.reviews().has(pid) && isSaved(pid) && cells().some(p => p.id === pid);
  }

  const choices = createDraftChoices(notebook, { drafts, revisions, pendingSaves, readCell, dropTitleTimer, save, flush });

  async function verifyServerText(pid: string) {
    if (verifying.has(pid)) return;
    verifying.add(pid);
    const atStart = revs(pid);
    const replaced = replacedCopies.of(pid);
    const review = drafts.reviews().get(pid);
    try {
      const p = await readCell(pid);
      // A newer live text removes the replaced copies or changes the review.
      if (isDisposed() || p?.id !== pid || !sameRevs(revs(pid), atStart)) return;
      if (replacedCopies.of(pid) !== replaced || drafts.reviews().get(pid) !== review) return;
      if (replaced?.some(copy => same(content(p), copy))) replacedCopies.forget(pid);
      drafts.observe(p);
      if (!drafts.has(pid) && takeServerText(revs(pid), atStart)) patchCell({ id: pid, title: p.title, text: p.text });
    } catch (e) {
      if (!isDisposed()) handleError(pid, e);
    } finally {
      verifying.delete(pid);
    }
  }

  function receiveLive(p: ZeppelinParagraph): ZeppelinParagraph {
    const local = cell(p.id);
    if (!local || !replacedCopies.includes(p)) {
      drafts.observe(p);
      return p;
    }
    void verifyServerText(p.id);
    return { ...p, title: local.title, text: local.text };
  }

  function recoverAdded(server: ZeppelinParagraph[]) {
    return server.map(p => cell(p.id) ? p : drafts.recover(p));
  }

  /** Takes the cells of a read. The snapshot is from the start of the read. */
  function applyRead(server: ZeppelinParagraph[], snapshot: RevSnapshot): ZeppelinParagraph[] {
    for (const p of server) if (revisions.isSameAs(snapshot, p.id)) drafts.observe(p);
    const local = cells();
    const keep = new Set(
      local.filter((p) => drafts.has(p.id) || !takeServerText(revs(p.id), revsAt(snapshot, p.id))).map((p) => p.id),
    );
    return reconcileNote(local, recoverAdded(server), keep);
  }

  /** Takes a cell with its result. The text of the user stays. */
  function applyResult(p: ZeppelinParagraph, atStart: ParagraphRevState) {
    if (sameRevs(revs(p.id), atStart)) drafts.observe(p);
    if (!drafts.has(p.id) && takeServerText(revs(p.id), atStart)) return patchCell(p);
    const local = cells().find((x) => x.id === p.id);
    patchCell({ ...p, title: local?.title, text: local?.text });
  }

  /** Shows a text of another client that the user did not see yet. */
  function takeUnseenText(server: ZeppelinParagraph) {
    const pid = server.id;
    const open = editor(pid);
    const text = server.text ?? "";
    const edited = drafts.has(pid) || !isSaved(pid) || (open && open.text() !== (cell(pid)?.text ?? ""));
    if (edited) return drafts.observe(server);
    open?.replace(text);
    patchCell({ id: pid, title: server.title, text });
  }

  return {
    drafts,
    rev,
    revs,
    snapshot: revisions.snapshot,
    isSameAs: revisions.isSameAs,
    editTitle,
    flushTitle,
    editText,
    saveAfter,
    flush,
    merge: choices.merge,
    keepLocal: choices.keepLocal,
    useServer: choices.useServer,
    discardUnconfirmed: choices.discardUnconfirmed,
    retry(pid: string) { if (!pendingSaves.has(pid)) void flush(pid); },
    retryUnconfirmed: choices.retryUnconfirmed,
    verifyReviews() { for (const pid of drafts.reviews().keys()) void verifyServerText(pid); },
    receiveLive,
    recoverAdded,
    applyRead,
    applyResult,
    takeUnseenText,
    /** The cells with a text or a title that the server does not have yet. */
    dirtyIds(): Set<string> {
      const dirty = new Set([...titleTimers.keys(), ...pendingSaves]);
      for (const p of cells()) if (drafts.has(p.id) || !isSaved(p.id)) dirty.add(p.id);
      return dirty;
    },
    dropTitleTimer,
  };
}
