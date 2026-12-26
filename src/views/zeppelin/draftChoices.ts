import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import { content, same, type Content, type notebookDrafts } from "../../zeppelin/drafts";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { Notebook } from "./notebook";
import type { Revisions } from "./revisions";

const DRAFT_SAVED = "The draft is already saved on the server. The app did not discard it.";

interface Options {
  drafts: ReturnType<typeof notebookDrafts>;
  revisions: Revisions;
  /** The cells with a request that is not complete. */
  pendingSaves: Set<string>;
  readCell: (pid: string) => Promise<ZeppelinParagraph>;
  dropTitleTimer: (pid: string) => void;
  save: (pid: string) => Promise<void>;
  flush: (pid: string) => Promise<boolean>;
}

/** What the user can do with a draft that is not on the server: combine it, keep it, or discard it. */
export function createDraftChoices(notebook: Notebook, options: Options) {
  const { ids, cell, editor, patchCell, handleError, isDisposed } = notebook;
  const { drafts, revisions, pendingSaves, readCell, dropTitleTimer, save, flush } = options;
  const discards = new Map<string, { missedRetry: boolean }>();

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
    revisions.bump(pid);
    editor(pid)?.replace(text);
    drafts.edit(current, merged);
    drafts.flush();
    patchCell({ id: pid, ...merged });
  }

  async function keepLocal(pid: string) {
    const review = drafts.reviews().get(pid);
    if (!review || !canResolve(pid)) return;
    const text = editor(pid)?.text();
    const revision = revisions.rev(pid);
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
      if (revisions.rev(pid) !== revision || editor(pid)?.text() !== text) return reportInfo("The draft changed. Check it before saving.");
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
    revisions.bump(pid);
    editor(pid)?.replace(copy.text);
    patchCell({ id: pid, ...copy });
  }

  function replaceDraft(pid: string, remote: Content) {
    showCopy(pid, remote);
    revisions.markSaved(pid);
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

  return { merge, keepLocal, useServer, discardUnconfirmed, retryUnconfirmed };
}
