import { compareNames } from "../sortOrder";
import type { ZeppelinNoteInfo } from "./types";

export interface NoteNode {
  name: string;
  path: string;
  note?: ZeppelinNoteInfo;
  children: NoteNode[];
}

export function notesTree(notes: ZeppelinNoteInfo[]): NoteNode[] {
  const root: NoteNode = { name: "", path: "", children: [] };
  for (const note of notes) {
    const path = (note.path ?? note.name).replace(/^\/+|\/+$/g, "");
    if (path === "") continue;
    const folders = path.split("/");
    const name = folders.pop()!;
    let node = root;
    for (const part of folders) {
      let child = node.children.find((c) => c.name === part && !c.note);
      if (!child) {
        child = { name: part, path: node.path ? `${node.path}/${part}` : part, children: [] };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({ name, path, note, children: [] });
  }
  const sort = (list: NoteNode[]) => {
    list.sort((a, b) => Number(Boolean(a.note)) - Number(Boolean(b.note)) || compareNames(a.name, b.name));
    list.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return root.children;
}

/** Keeps the notes with the text in their full path, and the folders of these notes. */
export function filterNotesTree(nodes: NoteNode[], text: string): NoteNode[] {
  if (text === "") return nodes;
  const needle = text.toLowerCase();
  return nodes.flatMap((node) => {
    if (node.note) return `/${node.path}`.toLowerCase().includes(needle) ? [node] : [];
    const children = filterNotesTree(node.children, text);
    return children.length > 0 ? [{ ...node, children }] : [];
  });
}
