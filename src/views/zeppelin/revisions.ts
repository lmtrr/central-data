import { sameRevs, type ParagraphRevState } from "../../zeppelin/serverCopy";

// An id that is not in the snapshot had no edit when the read started.
const NO_REVS: ParagraphRevState = { localRev: 0, savedRev: 0 };

export type RevSnapshot = ReadonlyMap<string, ParagraphRevState>;

export const revsAt = (snapshot: RevSnapshot, pid: string) => snapshot.get(pid) ?? NO_REVS;

/** The numbers of the edits of each cell: the last edit, and the last edit that the server has. */
export function createRevisions() {
  const local = new Map<string, number>();
  const saved = new Map<string, number>();
  const rev = (pid: string) => local.get(pid) ?? 0;
  const savedRev = (pid: string) => saved.get(pid) ?? 0;
  const revs = (pid: string): ParagraphRevState => ({ localRev: rev(pid), savedRev: savedRev(pid) });

  return {
    rev,
    savedRev,
    revs,
    isSaved: (pid: string) => rev(pid) === savedRev(pid),
    bump: (pid: string) => { local.set(pid, rev(pid) + 1); },
    markSaved: (pid: string, revision = rev(pid)) => { saved.set(pid, revision); },
    snapshot: (): RevSnapshot => new Map([...local.keys()].map(pid => [pid, revs(pid)])),
    isSameAs: (snapshot: RevSnapshot, pid: string) => sameRevs(revs(pid), revsAt(snapshot, pid)),
  };
}

export type Revisions = ReturnType<typeof createRevisions>;
