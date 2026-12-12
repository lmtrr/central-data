import { del, get, update } from "idb-keyval";

export interface Revision { title: string; text: string; replacedAt: number }
const MAX_REVISIONS = 20;
const key = (note: string, cell: string) => ["zeppelin.history", note, cell];

export async function revisions(note: string, cell: string): Promise<Revision[]> {
  return await get<Revision[]>(key(note, cell)) ?? [];
}

export function archiveRevision(note: string, cell: string, version: Revision) {
  return update<Revision[]>(key(note, cell), (list = []) => {
    if (list[0]?.text === version.text && list[0].title === version.title) return list;
    return [version, ...list].slice(0, MAX_REVISIONS);
  });
}

export function clearRevisions(note: string, cell: string) {
  return del(key(note, cell));
}
