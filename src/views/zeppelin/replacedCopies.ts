import { createEffect, on } from "solid-js";
import { content, same, type Content } from "../../zeppelin/drafts";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const LIMIT = 5;

/** The contents that the last saves of a cell replaced. A late live event can still bring them. */
export function createReplacedCopies(ids: () => string[]) {
  const copies = new Map<string, readonly Content[]>();
  createEffect(on(ids, present => copies.forEach((_, pid) => { if (!present.includes(pid)) copies.delete(pid); })));

  return {
    of: (pid: string) => copies.get(pid),
    forget: (pid: string) => { copies.delete(pid); },
    remember(pid: string, replaced: Content, saved: Content) {
      const older = (copies.get(pid) ?? []).filter(copy => !same(copy, saved));
      copies.set(pid, [...older, replaced].slice(-LIMIT));
    },
    /** Zeppelin can send the text from before a save after the answer to that save. A newer text ends this time. */
    includes(p: ZeppelinParagraph): boolean {
      const replaced = copies.get(p.id);
      if (!replaced) return false;
      if (replaced.some(copy => same(content(p), copy))) return true;
      copies.delete(p.id);
      return false;
    },
  };
}
