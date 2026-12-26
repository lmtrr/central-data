import { beforeEach, expect, it, vi } from "vitest";
import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { createCellStructure } from "./cellStructure";

vi.mock("../../dialogs", () => ({ confirmDialog: vi.fn() }));
vi.mock("../../status", () => ({ reportError: vi.fn(), reportInfo: vi.fn() }));

const RESULT = { code: "SUCCESS", msg: [{ type: "TEXT", data: "old" }] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(confirmDialog).mockResolvedValue(true);
});

/** A note in memory. `server` has the text of the cells that a read gives, and `calls` has the changes on the server. */
function openNote(...texts: string[]) {
  let cells = texts.map((text, i) => ({ id: `c${i}`, title: "", text, status: "READY" }) as ZeppelinParagraph);
  const server = new Map<string, Partial<ZeppelinParagraph>>();
  const revs = new Map<string, number>();
  const state = { disposed: false, cursor: undefined as number | undefined, busy: false };
  const dirty = new Set<string>();
  const calls: string[] = [];
  const change = (id: string, part: Partial<ZeppelinParagraph>) => {
    cells = cells.map(p => p.id === id ? { ...p, ...part } : p);
  };
  const find = (id: string) => cells.find(p => p.id === id);
  const api = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = params.paragraphId as string;
    if (method === "zeppelin.paragraph.get") return { ...find(id), ...server.get(id) };
    calls.push([method.split(".").at(-1), id ?? params.index].join(" "));
    return method === "zeppelin.paragraph.add" ? "new" : undefined;
  });
  const edits = {
    drafts: { recover: (p: ZeppelinParagraph) => p },
    flush: vi.fn(async (_id: string) => true),
    dirtyIds: () => dirty,
    rev: (id: string) => revs.get(id) ?? 0,
    editText: vi.fn(async (id: string, text: string) => {
      revs.set(id, (revs.get(id) ?? 0) + 1);
      change(id, { text });
    }),
  };
  const runs = { isBusy: () => state.busy, running: () => undefined, queue: () => undefined, run: vi.fn(async () => {}) };
  const forget = vi.fn();
  const notebook = {
    noteId: "n", api, note: () => ({ defaultInterpreterGroup: "spark", paragraphs: cells }), cells: () => cells,
    setNote: (note: { paragraphs: ZeppelinParagraph[] }) => { cells = note.paragraphs; },
    ids: () => cells.map(p => p.id), cell: find, select: vi.fn(), reload: vi.fn(), isDisposed: () => state.disposed,
    editor: () => ({ cursor: () => state.cursor, text: () => undefined, replace: vi.fn() }),
  };
  const structure = createCellStructure(notebook as never, {
    edits, runs, visibility: { isHidden: () => true }, prepareFocus: () => vi.fn(), forget,
  } as never);
  return {
    structure, api, calls, change, server, dirty, state, edits, runs, forget, find,
    move: () => { cells = [...cells].reverse(); },
    texts: () => cells.map(p => p.text),
  };
}

type Note = ReturnType<typeof openNote>;

it("joins the text of two cells and then deletes the second cell", async () => {
  const note = openNote("%md a", "%md b", "%md c");
  await note.structure.joinWithNext("c0");
  expect(note.find("c0")?.text).toBe("%md a\nb");
  expect(note.calls).toEqual(["delete c1"]);
  expect(confirmDialog).not.toHaveBeenCalled();
});

it.each<[string, (note: Note) => void]>([
  ["the first cell runs", note => note.change("c0", { status: "RUNNING" })],
  ["the next cell runs", note => note.change("c1", { status: "PENDING" })],
  ["the first cell is not saved", note => note.dirty.add("c0")],
  ["the next cell is not saved", note => note.dirty.add("c1")],
  ["the save of one cell fails", note => note.edits.flush.mockImplementation(async id => id === "c0")],
  ["the order changes during the save", note => note.edits.flush.mockImplementation(async id => {
    if (id === "c1") note.move();
    return true;
  })],
  ["the note closes during the save", note => note.edits.flush.mockImplementation(async () => note.state.disposed = true)],
  ["the user keeps the results of the next cell", note => {
    note.change("c1", { results: RESULT });
    vi.mocked(confirmDialog).mockResolvedValue(false);
  }],
])("does not join when %s", async (_, prepare) => {
  const note = openNote("%md a", "%md b", "%md c");
  prepare(note);
  await note.structure.joinWithNext("c0");
  expect(note.edits.editText).not.toHaveBeenCalled();
  expect(note.calls).toEqual([]);
});

it("does not join the last cell with a cell that does not exist", async () => {
  const note = openNote("%md a", "%md b");
  await note.structure.joinWithNext("c1");
  await note.structure.joinWithNext("gone");
  expect(note.texts()).toEqual(["%md a", "%md b"]);
  expect(note.calls).toEqual([]);
});

it.each<[string, (note: Note) => void]>([
  ["the server has a different text in it", note => note.server.set("c1", { text: "%md other" })],
  ["the server has a different title for it", note => note.server.set("c1", { title: "Other" })],
  ["it runs on the server", note => note.server.set("c1", { status: "RUNNING" })],
  ["the server does not have the joined text", note => note.server.set("c0", { text: "%md a" })],
  ["the app has a new edit of it", note => note.edits.editText.mockImplementation(async (id, text) => {
    note.change(id, { text });
    note.dirty.add("c1");
  })],
])("keeps the second cell of a join when %s", async (_, prepare) => {
  const note = openNote("%md a", "%md b");
  prepare(note);
  await note.structure.joinWithNext("c0");
  expect(note.calls).toEqual([]);
  expect(reportInfo).toHaveBeenCalledWith("The join stopped. Check both cells. The app did not delete the second cell.");
});

it("splits a cell at the cursor and puts the second part after it", async () => {
  const note = openNote("%md x", "%md a\nb");
  note.state.cursor = "%md a\n".length;
  await note.structure.split("c1");
  expect(note.calls).toEqual(["add 2"]);
  expect(note.api).toHaveBeenCalledWith("zeppelin.paragraph.add", expect.objectContaining({ text: "%md\nb" }));
  expect(note.find("c1")?.text).toBe("%md a");
});

it.each<[string, (note: Note) => void]>([
  ["the insert fails", note => note.api.mockRejectedValue(new Error("refused"))],
  ["the server gives no ID for the new cell", note => note.api.mockResolvedValue(null)],
  ["the cell changes during the insert", note => note.api.mockImplementation(async () => {
    note.change("c0", { text: "%md a\nb\nc" });
    return "new";
  })],
])("keeps the complete text of a split cell when %s", async (_, prepare) => {
  const note = openNote("%md a\nb");
  note.state.cursor = "%md a\n".length;
  prepare(note);
  await note.structure.split("c0");
  expect(note.edits.editText).not.toHaveBeenCalled();
  expect(note.find("c0")?.text).toContain("%md a\nb");
});

it.each<[string, (note: Note) => void]>([
  ["the cell runs", note => note.change("c0", { status: "RUNNING" })],
  ["the save fails", note => note.edits.flush.mockResolvedValue(false)],
  ["a new edit comes during the save", note => note.edits.flush.mockImplementation(async () => {
    note.dirty.add("c0");
    return true;
  })],
  ["one part is empty", note => { note.state.cursor = 0; }],
])("does not split when %s", async (_, prepare) => {
  const note = openNote("%md a\nb");
  note.state.cursor = "%md a\n".length;
  prepare(note);
  await note.structure.split("c0");
  expect(note.calls).toEqual([]);
});

it("deletes a cell one time, and only after the user agrees", async () => {
  const note = openNote("%md a", "%md b");
  vi.mocked(confirmDialog).mockResolvedValueOnce(false);
  await note.structure.remove("c1");
  expect(note.calls).toEqual([]);
  await Promise.all([note.structure.remove("c1"), note.structure.remove("c1")]);
  expect(note.calls).toEqual(["delete c1"]);
  expect(confirmDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Delete cell 2?" }));
  expect(note.forget).toHaveBeenCalledExactlyOnceWith("c1", ["c0", "c1"]);
  expect(note.structure.isDeleting("c1")).toBe(false);
});

it.each(["a;b", "a${b}"])("does not make a cell for the unsafe name %s", async text => {
  const note = openNote("%md a");
  await note.structure.inspect(text);
  expect(note.calls).toEqual([]);
  expect(reportError).toHaveBeenCalledWith("This name cannot be used in a generated cell.");
});

it("runs a generated cell only when the server has exactly its text", async () => {
  const run = async (server: Partial<ZeppelinParagraph>) => {
    const note = openNote("%md a");
    note.server.set("new", { id: "new", text: "%sql show tables", status: "READY", ...server });
    await note.structure.inspect("%sql show tables");
    return note.runs.run.mock.calls.length;
  };
  expect(await run({})).toBe(1);
  expect(await run({ text: "%sql drop table a" })).toBe(0);
  expect(await run({ id: "c0" })).toBe(0);
  expect(await run({ status: "RUNNING" })).toBe(0);
  expect(await run({ status: "FINISHED" })).toBe(0);
});
