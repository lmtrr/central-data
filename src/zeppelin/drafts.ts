import { createSignal } from "solid-js";
import type { ZeppelinParagraph } from "./types";

export type Content = { title: string; text: string };
type Draft = {
  base: Content;
  local: Content;
  sending?: Content;
  /** The server can have these copies, because their saves got no answer. */
  unanswered?: Content[];
};
type Review = { remote: Content; recovered: boolean; local: Content; base?: Content };
const WRITE_DELAY_MS = 150;
const UNKNOWN_REASON = "Save not confirmed.";
const KEY_PREFIX = "zeppelin.draft:";

export function content(p: ZeppelinParagraph): Content {
  return { title: p.title ?? "", text: p.text ?? "" };
}

export function same(a: Content, b: Content) {
  return a.title === b.title && a.text === b.text;
}

const isContent = (value: unknown): value is Content => {
  const { title, text } = (value ?? {}) as Partial<Content>;
  return typeof title === "string" && typeof text === "string";
};

/** Gives undefined when the stored value has a different format. */
function parseCopy(raw: string): { local: Content; base?: Content } | undefined {
  const saved = JSON.parse(raw);
  if (!isContent(saved)) return;
  const base = (saved as { base?: unknown }).base;
  return {
    local: { title: saved.title, text: saved.text },
    base: isContent(base) ? { title: base.title, text: base.text } : undefined,
  };
}

function without<T>(map: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> {
  return map.has(id) ? new Map([...map].filter(([other]) => other !== id)) : map;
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
  const [reviews, setReviews] = createSignal<ReadonlyMap<string, Review>>(new Map());
  const [unconfirmed, setUnconfirmed] = createSignal<ReadonlyMap<string, string>>(new Map());
  const key = (id: string) => KEY_PREFIX + JSON.stringify([connection, note, id]);
  const notePrefix = `${KEY_PREFIX}${JSON.stringify([connection, note]).slice(0, -1)},`;
  let warned = false;

  function storageError() {
    if (warned) return;
    warned = true;
    warn("Local draft storage is unavailable. Keep this tab open until the server saves your edits.");
  }

  /** Gives undefined after a failure of the storage. */
  function withStorage<T>(action: () => T): T | undefined {
    try {
      return action();
    } catch {
      storageError();
    }
  }

  /** Gives false when a different tab changed the copy. */
  function write(id: string, draft: Draft): boolean {
    const isRetry = written.has(id) || failedWrites.has(id);
    if (isRetry && (written.get(id) ?? null) !== localStorage.getItem(key(id))) return false;
    const raw = JSON.stringify({ ...draft.local, base: draft.base });
    localStorage.setItem(key(id), raw);
    written.set(id, raw);
    return true;
  }

  function erase(id: string): boolean {
    // A previous tab can finish its save after this note has opened again.
    if (written.get(id) === localStorage.getItem(key(id))) localStorage.removeItem(key(id));
    written.delete(id);
    return true;
  }

  function persist(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    const draft = drafts.get(id);
    if (withStorage(() => (draft ? write(id, draft) : erase(id)))) {
      failedWrites.delete(id);
      return;
    }
    failedWrites.add(id);
    storageError();
  }

  function readStored(id: string) {
    const raw = localStorage.getItem(key(id));
    const copy = raw ? parseCopy(raw) : undefined;
    if (raw && copy) written.set(id, raw);
    return copy;
  }

  /** Gives the cell of a stored copy of this note. */
  function storedId(name: string): string | undefined {
    if (!name.startsWith(notePrefix)) return;
    const id = JSON.parse(name.slice(KEY_PREFIX.length))[2];
    return typeof id === "string" && key(id) === name ? id : undefined;
  }

  const release = (id: string) => setReviews(previous => without(previous, id));
  const confirmed = (id: string) => setUnconfirmed(previous => without(previous, id));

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
    const names = withStorage(() => Object.keys(localStorage)) ?? [];
    for (const id of names.map(name => withStorage(() => storedId(name)))) {
      if (id === undefined || present.has(id) || copies.has(id)) continue;
      const copy = withStorage(() => readStored(id));
      if (copy) copies.set(id, copy.local);
    }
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
    const stored = withStorage(() => readStored(p.id));
    if (!stored) return p;
    const { local, base } = stored;
    const remote = content(p);
    if (same(local, remote)) {
      discard(p.id);
      return p;
    }
    drafts.set(p.id, { base: base ?? remote, local });
    setReviews(prev => new Map(prev).set(p.id, { remote, recovered: true, local, base }));
    return { ...p, ...local };
  }

  function observe(p: ZeppelinParagraph) {
    const draft = drafts.get(p.id);
    if (!draft) return;
    const remote = content(p);
    if (draft.sending && same(remote, draft.sending)) return;
    const review = reviews().get(p.id);
    if (!review && draft.unanswered?.some(copy => same(remote, copy))) draft.base = remote;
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
      draft.unanswered = undefined;
      confirmed(id);
    } else {
      draft.unanswered = [...draft.unanswered ?? [], draft.sending];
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
      pending.forEach(persist);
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
