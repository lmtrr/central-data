import { describe, expect, it } from "vitest";
import { notesTree } from "./noteTree";
import type { ZeppelinNoteInfo } from "./types";

const n = (id: string, path: string): ZeppelinNoteInfo => ({ id, name: path, path });

describe("notesTree", () => {
  it.each([["/a/b", "/a"], ["/a", "/a/b"]])("shows a note and a folder with the same name: %s, %s", (first, second) => {
    const tree = notesTree([n(first, first), n(second, second)]);
    expect(tree.map((t) => [t.name, t.note?.id, t.children.map((c) => c.note?.id)]))
      .toEqual([["a", undefined, ["/a/b"]], ["a", "/a", []]]);
  });

  it("builds a folder tree sorted folders-first", () => {
    const tree = notesTree([n("1", "/b/note"), n("2", "/a/deep/x"), n("3", "/a/y"), n("4", "top")]);
    expect(tree.map((t) => t.name)).toEqual(["a", "b", "top"]);
    expect(tree[0].children.map((t) => t.name)).toEqual(["deep", "y"]);
    expect(tree[0].children[0].children[0].note?.id).toBe("2");
    expect(tree[2].note?.id).toBe("4");
  });
});

it("puts the note 2 before the note 10", () => {
  const paths = ["/10. Join", "/2. Load", "/1. Start"];
  expect(notesTree(paths.map((path) => ({ id: path, path, name: path.slice(1) }))).map((n) => n.name)).toEqual(["1. Start", "2. Load", "10. Join"]);
});
