import type { ZeppelinParagraph } from "./types";

export function reconcileNote(
  local: ZeppelinParagraph[],
  server: ZeppelinParagraph[],
  dirtyIds: ReadonlySet<string>,
): ZeppelinParagraph[] {
  const byId = new Map(local.map((p) => [p.id, p]));
  return server.map((sp) => {
    const lp = byId.get(sp.id);
    if (!lp || !dirtyIds.has(sp.id)) return sp;
    return { ...sp, title: lp.title ?? sp.title, text: lp.text ?? sp.text };
  });
}

export interface ParagraphRevState {
  localRev: number;
  savedRev: number;
}

export function sameRevs(now: ParagraphRevState, atStart: ParagraphRevState): boolean {
  return now.localRev === atStart.localRev && now.savedRev === atStart.savedRev;
}

export function takeServerText(now: ParagraphRevState, atStart: ParagraphRevState): boolean {
  return sameRevs(now, atStart) && now.localRev === now.savedRev;
}
