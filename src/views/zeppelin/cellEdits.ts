import { createEffect, on, onCleanup, type Accessor } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";
import { confirmDialog } from "../../dialogs";
import { errorText } from "../../errorText";
import { reportError, reportInfo } from "../../status";
import { setting } from "../../store";
import { content, notebookDrafts, same, type Content } from "../../zeppelin/drafts";
import { reconcileNote, sameRevs, takeServerText, type ParagraphRevState } from "../../zeppelin/helpers";
import { trackSave } from "../../zeppelin/runningSaves";
import { createSaveQueue } from "../../zeppelin/saveQueue";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const TITLE_DEBOUNCE_MS = 800;
const REPLACED_LIMIT = 5;
const DRAFT_SAVED = "The draft is already saved on the server. The app did not discard it.";
// An id that is not in the snapshot had no edit when the read started.
const NO_REVS: ParagraphRevState = { localRev: 0, savedRev: 0 };

export type RevSnapshot = ReadonlyMap<string, ParagraphRevState>;

interface Options {
  connectionId: string;
  noteId: string;
  tabKey: string;
  /** The setting that keeps the old versions of the cells on this device. */
  historyKey: string;
  api: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
  ids: Accessor<string[]>;
  cells: Accessor<ZeppelinParagraph[]>;
  cell: (pid: string) => ZeppelinParagraph | undefined;
  editor: (pid: string) => EditorHandle | undefined;
  patchCell: (change: Partial<ZeppelinParagraph> & { id: string }) => void;
  /** Gives true when the error needs no message, for example after another client removed the cell. */
  handleError: (pid: string, error: unknown) => boolean;
  isDisposed: () => boolean;
}

/** The edits of the titles and the code: their saves, their local drafts, and the conflicts with the server copy. */
export function createCellEdits(options: Options) {
  const { connectionId, noteId, tabKey, historyKey, api, ids, cells, cell, editor, patchCell, handleError, isDisposed } = options;
  const localRevs = new Map<string, number>();
  const savedRevs = new Map<string, number>();
  const rev = (pid: string) => localRevs.get(pid) ?? 0;
  const savedRev = (pid: string) => savedRevs.get(pid) ?? 0;
  const revs = (pid: string): ParagraphRevState => ({ localRev: rev(pid), savedRev: savedRev(pid) });
  const isSaved = (pid: string) => rev(pid) === savedRev(pid);
  const bumpRev = (pid: string) => localRevs.set(pid, rev(pid) + 1);
  const isSameAs = (snapshot: RevSnapshot, pid: string) => sameRevs(revs(pid), snapshot.get(pid) ?? NO_REVS);

  const pendingSaves = new Set<string>();
  const saveQueues = new Map<string, () => Promise<void>>();
  const titleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // The contents that the last saves of a cell replaced. A late live event can still bring them.
  const replacedCopies = new Map<string, Content[]>();
  const verifying = new Set<string>();
  const discards = new Map<string, { missedRetry: boolean }>();
  const drafts = notebookDrafts(connectionId, noteId, reportError, (pid, copy) => {
    savedRevs.set(pid, rev(pid));
    patchCell({ id: pid, ...copy });
  });
  createEffect(on(ids, present => replacedCopies.forEach((_, pid) => { if (!present.includes(pid)) replacedCopies.delete(pid); })));
  onCleanup(() => { for (const pid of [...titleTimers.keys()]) void flushTitle(pid); });

  const readCell = (pid: string) => api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });

  function dropTitleTimer(pid: string) {
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
  }

  function editTitle(pid: string, title: string) {
    const edited = cell(pid);
    if (edited) drafts.edit(edited, { title });
    bumpRev(pid);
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
    bumpRev(pid);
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

  async function send(pid: string) {
    const p = cells().find((x) => x.id === pid);
    if (!p || drafts.reviews().has(pid) || isSaved(pid)) return;
    const sentRev = rev(pid);
    const pending = drafts.sending(p);
    if (!pending) {
      savedRevs.set(pid, sentRev);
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
        return;
      }
      savedRevs.set(pid, sentRev);
      if (!same(expected, local)) rememberReplaced(pid, expected, local);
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
    }
  }

  function rememberReplaced(pid: string, replaced: Content, saved: Content) {
    const older = (replacedCopies.get(pid) ?? []).filter(copy => !same(copy, saved));
    replacedCopies.set(pid, [...older, replaced].slice(-REPLACED_LIMIT));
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

  async function merge(pid: string, showDifference: () => void) {
    const review = drafts.reviews().get(pid);
    if (!review?.base || pendingSaves.has(pid)) return;
    const { mergeLines } = await import("../../zeppelin/merge");
    if (isDisposed() || drafts.reviews().get(pid) !== review || !cell(pid)) return;
    const { base, local, remote } = review;
    const text = mergeLines(base.text, local.text, remote.text);
    const title = mergeLines(base.title, local.title, remote.title);
    if (text === undefined || title === undefined) {
      showDifference();
      return reportInfo("Both copies changed the same lines. Choose one copy.");
    }
    const merged = { text, title };
    if (text === local.text && title === local.title) return reportInfo("The local draft already contains these changes.");
    if (!await confirmDialog({ title: "Use this combined draft?", confirmLabel: "Use draft",
      edits: [{ label: "Title", before: local.title, after: title }, { label: "Code", before: local.text, after: text }],
    })) return;
    const current = cell(pid);
    if (isDisposed() || !current || drafts.reviews().get(pid) !== review || pendingSaves.has(pid)) return;
    dropTitleTimer(pid);
    bumpRev(pid);
    editor(pid)?.replace(text);
    drafts.edit(current, merged);
    drafts.flush();
    patchCell({ id: pid, ...merged });
  }

  async function keepLocal(pid: string) {
    const review = drafts.reviews().get(pid);
    if (!review || !canResolve(pid)) return;
    const text = editor(pid)?.text();
    const revision = rev(pid);
    pendingSaves.add(pid);
    try {
      const fresh = await readCell(pid);
      if (isDisposed() || drafts.reviews().get(pid) !== review || !cell(pid)) return;
      if (fresh?.id !== pid) return reportInfo("Cannot verify this cell. The draft was not sent.");
      if (!same(content(fresh), review.remote)) {
        drafts.observe(fresh);
        if (!drafts.has(pid)) return;
        return reportInfo("The server copy changed. Compare it again before saving.");
      }
      if (rev(pid) !== revision || editor(pid)?.text() !== text) return reportInfo("The draft changed. Check it before saving.");
    } catch (error) {
      return reportError(error);
    } finally {
      pendingSaves.delete(pid);
    }
    const choice = drafts.acceptLocal(pid);
    if (!choice) return;
    showCopy(pid, choice);
    void save(pid);
  }

  function useServer(pid: string) {
    const review = drafts.reviews().get(pid);
    if (review && canResolve(pid)) replaceDraft(pid, review.remote);
  }

  function canResolve(pid: string): boolean {
    if (!cell(pid)) return false;
    if (pendingSaves.has(pid)) reportInfo("Wait for the current save to finish.");
    return !pendingSaves.has(pid);
  }

  function showCopy(pid: string, copy: Content) {
    dropTitleTimer(pid);
    bumpRev(pid);
    editor(pid)?.replace(copy.text);
    patchCell({ id: pid, ...copy });
  }

  function replaceDraft(pid: string, remote: Content) {
    showCopy(pid, remote);
    savedRevs.set(pid, rev(pid));
    drafts.discard(pid);
  }

  function canDiscardUnconfirmed(pid: string): boolean {
    if (isDisposed() || !cell(pid) || drafts.reviews().has(pid)) return false;
    const isPending = pendingSaves.has(pid);
    if (!isPending && drafts.unconfirmed().has(pid)) return true;
    reportInfo(isPending ? "Wait for the current save to finish." : DRAFT_SAVED);
    return false;
  }

  function editorCopy(pid: string): Content {
    const shown = cell(pid);
    return { title: shown?.title ?? "", text: editor(pid)?.text() ?? shown?.text ?? "" };
  }

  async function discardUnconfirmed(pid: string) {
    if (discards.has(pid) || !canDiscardUnconfirmed(pid)) return;
    const discard = { missedRetry: false };
    discards.set(pid, discard);
    try {
      await confirmDiscardUnconfirmed(pid);
    } finally {
      discards.delete(pid);
      if (discard.missedRetry) retry(pid);
    }
  }

  async function confirmDiscardUnconfirmed(pid: string) {
    const title = `Discard the local draft of cell ${ids().indexOf(pid) + 1}?`;
    if (!await confirmDialog({ title, confirmLabel: "Discard", danger: true }) || !canDiscardUnconfirmed(pid)) return;
    const discarded = editorCopy(pid);
    try {
      const fresh = await readCell(pid);
      if (!canDiscardUnconfirmed(pid)) return;
      if (fresh?.id !== pid) return reportInfo("Cannot verify this cell. The draft was not discarded.");
      if (!same(editorCopy(pid), discarded)) return reportInfo("The draft changed. Check it before you discard it.");
      replaceDraft(pid, content(fresh));
    } catch (error) {
      if (isDisposed() || handleError(pid, error)) return;
      reportError(error);
    }
  }

  function retry(pid: string) {
    if (!isDisposed() && drafts.unconfirmed().has(pid) && !pendingSaves.has(pid)) void flush(pid);
  }

  /** A save that failed without a connection gets one new attempt. A save that the server refuses does not loop. */
  function retryUnconfirmed() {
    for (const pid of drafts.unconfirmed().keys()) {
      const discard = discards.get(pid);
      if (discard) discard.missedRetry = true;
      else retry(pid);
    }
  }

  async function verifyServerText(pid: string) {
    if (verifying.has(pid)) return;
    verifying.add(pid);
    const atStart = revs(pid);
    const replaced = replacedCopies.get(pid);
    const review = drafts.reviews().get(pid);
    try {
      const p = await readCell(pid);
      // A newer live text removes the replaced copies or changes the review.
      if (isDisposed() || p?.id !== pid || !sameRevs(revs(pid), atStart)) return;
      if (replacedCopies.get(pid) !== replaced || drafts.reviews().get(pid) !== review) return;
      if (replaced?.some(copy => same(content(p), copy))) replacedCopies.delete(pid);
      drafts.observe(p);
      if (!drafts.has(pid) && takeServerText(revs(pid), atStart)) patchCell({ id: pid, title: p.title, text: p.text });
    } catch (e) {
      if (!isDisposed()) handleError(pid, e);
    } finally {
      verifying.delete(pid);
    }
  }

  /** Zeppelin can send the text from before a save after the answer to that save. */
  function isReplacedCopy(p: ZeppelinParagraph): boolean {
    const replaced = replacedCopies.get(p.id);
    if (!replaced) return false;
    if (replaced.some(copy => same(content(p), copy))) return true;
    replacedCopies.delete(p.id);
    return false;
  }

  function receiveLive(p: ZeppelinParagraph): ZeppelinParagraph {
    const local = cell(p.id);
    if (!local || !isReplacedCopy(p)) {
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
    for (const p of server) if (isSameAs(snapshot, p.id)) drafts.observe(p);
    const local = cells();
    const keep = new Set(
      local.filter((p) => drafts.has(p.id) || !takeServerText(revs(p.id), snapshot.get(p.id) ?? NO_REVS)).map((p) => p.id),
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
    snapshot: (): RevSnapshot => new Map([...localRevs.keys()].map(pid => [pid, revs(pid)])),
    isSameAs,
    editTitle,
    flushTitle,
    editText,
    flush,
    merge,
    keepLocal,
    useServer,
    discardUnconfirmed,
    retry(pid: string) { if (!pendingSaves.has(pid)) void flush(pid); },
    retryUnconfirmed,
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
