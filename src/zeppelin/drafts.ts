import { createSignal } from "solid-js";
import type { ZeppelinParagraph } from "./types";

export type Content = { title: string; text: string };
type Draft = { base: Content; local: Content; sending?: Content };
type Review = { remote: Content; recovered: boolean; local: Content; base?: Content };
const WRITE_DELAY_MS = 150;
const UNKNOWN_REASON = "Save not confirmed.";

export function content(p: ZeppelinParagraph): Content {
  return { title: p.title ?? "", text: p.text ?? "" };
}

export function same(a: Content, b: Content) {
  return a.title === b.title && a.text === b.text;
}

export function notebookDrafts(
  connection: string,
  note: string,
  warn: (message: string) => void,
  onServerMatch: (id: string, copy: Content) => void = () => {},
) {
  const drafts = new Map<string, Draft>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const written = new Map<string, string>();
  const failedWrites = new Set<string>();
  const [reviews, setReviews] = createSignal(new Map<string, Review>());
  const [unconfirmed, setUnconfirmed] = createSignal<ReadonlyMap<string, string>>(new Map());
  const key = (id: string) => `zeppelin.draft:${JSON.stringify([connection, note, id])}`;
  const prefix = `zeppelin.draft:${JSON.stringify([connection, note]).slice(0, -1)},`;
  let warned = false;

  function storageError() {
    if (warned) return;
    warned = true;
    warn("Local draft storage is unavailable. Keep this tab open until the server saves your edits.");
  }

  function persist(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    try {
      const draft = drafts.get(id);
      if (draft) {
        const retry = written.has(id) || failedWrites.has(id);
        if (retry && (written.get(id) ?? null) !== localStorage.getItem(key(id))) {
          failedWrites.add(id);
          storageError();
          return;
        }
        const raw = JSON.stringify({ ...draft.local, base: draft.base });
        localStorage.setItem(key(id), raw);
        written.set(id, raw);
      } else {
        // A previous tab can finish its save after this note has opened again.
        if (written.get(id) === localStorage.getItem(key(id))) localStorage.removeItem(key(id));
        written.delete(id);
      }
      failedWrites.delete(id);
    } catch {
      failedWrites.add(id);
      storageError();
    }
  }

  function release(id: string) {
    setReviews(previous => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  function confirmed(id: string) {
    setUnconfirmed(previous => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  function discard(id: string) {
    drafts.delete(id);
    confirmed(id);
    release(id);
    persist(id);
  }

  function discardMatched(id: string, copy: Content) {
    discard(id);
    onServerMatch(id, copy);
  }

  function edit(p: ZeppelinParagraph, change: Partial<Content>, originalText?: string) {
    const base = content(p);
    if (originalText !== undefined) base.text = originalText;
    const draft = drafts.get(p.id) ?? { base, local: content(p) };
    draft.local = { ...draft.local, ...change };
    if (!draft.sending && !unconfirmed().has(p.id) && !reviews().has(p.id) && same(draft.local, draft.base)) return discard(p.id);
    drafts.set(p.id, draft);
    const active = reviews().get(p.id);
    if (active) setReviews(prev => new Map(prev).set(p.id, { ...active, local: draft.local }));
    if (originalText !== undefined && originalText !== p.text && !active) observe(p);
    if (!timers.has(p.id)) timers.set(p.id, setTimeout(() => persist(p.id), WRITE_DELAY_MS));
  }

  function missing(ids: readonly string[]) {
    const present = new Set(ids);
    const copies = new Map<string, Content>();
    for (const [id, draft] of drafts) {
      if (present.has(id)) continue;
      copies.set(id, draft.local);
      if (timers.has(id)) persist(id);
    }
    try {
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(prefix)) continue;
        try {
          const id = JSON.parse(name.slice("zeppelin.draft:".length))[2];
          if (typeof id !== "string" || key(id) !== name || present.has(id) || copies.has(id)) continue;
          const raw = localStorage.getItem(name);
          if (!raw) continue;
          const copy = JSON.parse(raw);
          if (typeof copy?.text !== "string" || typeof copy.title !== "string") continue;
          written.set(id, raw);
          copies.set(id, { title: copy.title, text: copy.text });
        } catch { storageError(); }
      }
    } catch { storageError(); }
    return [...copies].map(([id, copy]) => ({ id, ...copy }));
  }

  function reopen(p: ZeppelinParagraph, draft: Draft): ZeppelinParagraph {
    const remote = content(p);
    if (!draft.sending && same(remote, draft.local)) {
      discardMatched(p.id, remote);
      return p;
    }
    observe(p);
    // The reply to a save in flight decides if the draft needs a review.
    if (!draft.sending && !reviews().has(p.id)) {
      setReviews(prev => new Map(prev).set(p.id, { remote, recovered: true, local: draft.local, base: draft.base }));
    }
    return { ...p, ...draft.local };
  }

  function recover(p: ZeppelinParagraph): ZeppelinParagraph {
    // The stored copy can be older, because the write is delayed or storage is not available.
    const draft = drafts.get(p.id);
    if (draft) return reopen(p, draft);
    try {
      const raw = localStorage.getItem(key(p.id));
      if (!raw) return p;
      const saved = JSON.parse(raw);
      if (typeof saved?.title !== "string" || typeof saved.text !== "string") return p;
      const local = { title: saved.title, text: saved.text };
      written.set(p.id, raw);
      const base = content(p);
      if (same(local, base)) {
        discard(p.id);
        return p;
      }
      const original = typeof saved.base?.title === "string" && typeof saved.base.text === "string" ?
        { title: saved.base.title as string, text: saved.base.text as string } : undefined;
      drafts.set(p.id, { base: original ?? base, local });
      setReviews(prev => new Map(prev).set(p.id, { remote: base, recovered: true, local, base: original }));
      return { ...p, ...local };
    } catch { storageError(); return p; }
  }

  function observe(p: ZeppelinParagraph) {
    const draft = drafts.get(p.id);
    if (!draft) return;
    const remote = content(p);
    if (draft.sending && same(remote, draft.sending)) return;
    const review = reviews().get(p.id);
    const waits = review || unconfirmed().has(p.id);
    if (waits && !draft.sending && same(remote, draft.local)) return discardMatched(p.id, remote);
    if (review && same(remote, review.remote)) return;
    if (!review && (same(remote, draft.base) || same(remote, draft.local))) return;
    setReviews(prev => new Map(prev).set(p.id, { remote, recovered: same(remote, draft.base), local: draft.local, base: draft.base }));
  }

  function sending(p: ZeppelinParagraph) {
    const draft = drafts.get(p.id);
    if (!draft) return;
    if (timers.has(p.id) || failedWrites.has(p.id)) persist(p.id);
    draft.sending = draft.local;
    return { expected: draft.base, local: draft.sending };
  }

  function restore(p: ZeppelinParagraph, local: Content) {
    if (drafts.has(p.id)) return false;
    const base = content(p);
    drafts.set(p.id, { base, local });
    setReviews(prev => new Map(prev).set(p.id, { remote: base, recovered: true, local }));
    persist(p.id);
    return true;
  }

  function settled(id: string, success: boolean, reason = UNKNOWN_REASON) {
    const draft = drafts.get(id);
    if (!draft?.sending) return;
    if (success) {
      draft.base = draft.sending;
      confirmed(id);
    } else {
      setUnconfirmed(previous => new Map(previous).set(id, reason));
    }
    draft.sending = undefined;
    if (success && same(draft.base, draft.local) && !reviews().has(id)) discard(id);
    else if (timers.has(id) || success) persist(id);
  }

  return {
    edit, recover, restore, observe, reviews, discard, sending, settled, missing, unconfirmed,
    has: (id: string) => drafts.has(id),
    flush(event?: Event) {
      const pending = new Set([...failedWrites, ...timers.keys()]);
      pending.forEach(id => persist(id));
      if (failedWrites.size && event?.cancelable) event.preventDefault();
    },
    acceptLocal(id: string) {
      const draft = drafts.get(id);
      const review = reviews().get(id);
      if (!draft || !review) return;
      draft.base = review.remote;
      persist(id);
      confirmed(id);
      release(id);
      return draft.local;
    },
  };
}
