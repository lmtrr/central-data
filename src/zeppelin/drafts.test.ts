// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { notebookDrafts } from "./drafts";

const cell = { id: "a", title: "Title", text: "original" };
const open = (connection = "local") => notebookDrafts(connection, "note", vi.fn());
afterEach(() => { localStorage.clear(); });

it("keeps the same review when another client repeats the same conflicting snapshot", () => {
  const drafts = open();
  drafts.edit(cell, { text: "mine" });
  const remote = { ...cell, text: "theirs" };
  drafts.observe(remote);
  const review = drafts.reviews().get(cell.id);
  expect(review?.remote.text).toBe("theirs");
  drafts.observe({ ...remote, status: "FINISHED" });
  expect(drafts.reviews().get(cell.id)).toBe(review);
  drafts.observe({ ...remote, text: "changed again" });
  expect(drafts.reviews().get(cell.id)).not.toBe(review);
  drafts.discard(cell.id);
});

it("recovers a draft after restart while the first save is still in flight", () => {
  const drafts = open();
  drafts.edit(cell, { text: "pending" });
  drafts.sending({ ...cell, text: "pending" });
  const reopened = open();
  expect(reopened.recover(cell).text).toBe("pending");
  expect(reopened.reviews().get(cell.id)?.recovered).toBe(true);
  drafts.discard(cell.id);
});

it("retries failed draft storage on flush even without another edit", () => {
  const drafts = open();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("unavailable"); });
  try {
    drafts.edit(cell, { text: "unsaved" });
    drafts.flush();
    expect(localStorage.length).toBe(0);
    drafts.flush();
    expect(open().recover(cell).text).toBe("unsaved");
  } finally { write.mockRestore(); }
});

it("reports a failed close write until the draft reaches storage", () => {
  const drafts = open();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
  try {
    drafts.edit(cell, { text: "unsaved" });
    const first = new Event("central-data:flush-drafts", { cancelable: true });
    drafts.flush(first);
    expect(first.defaultPrevented).toBe(true);
    const retry = new Event("central-data:flush-drafts", { cancelable: true });
    drafts.flush(retry);
    expect(retry.defaultPrevented).toBe(false);
  } finally { write.mockRestore(); }
});

it("preserves a newer draft when the previous tab finishes its save", () => {
  const first = open();
  first.edit(cell, { text: "one" });
  first.flush();
  first.sending({ ...cell, text: "one" });
  const second = open();
  second.edit(second.recover(cell), { text: "two" });
  second.flush();
  first.settled(cell.id, true);
  expect(open().recover(cell).text).toBe("two");
  expect(open("other").recover(cell).text).toBe("original");
});

it("limits removed drafts to this note and keeps a newer copy on discard", () => {
  const first = open();
  first.edit(cell, { text: "before" });
  expect(first.missing([])).toEqual([{ id: "a", title: "Title", text: "before" }]);
  const second = open();
  expect(second.missing(["a"])).toEqual([]);
  expect(open("other").missing([])).toEqual([]);
  expect(notebookDrafts("local", "n", vi.fn()).missing([])).toEqual([]);
  second.edit(cell, { text: "after" });
  second.flush();
  first.discard("a");
  expect(open().missing([])[0].text).toBe("after");
});

it("keeps the latest edits through an echo and a failed follow-up save", () => {
  const drafts = open();
  const sent = { ...cell, text: "one" };
  drafts.edit(cell, sent);
  drafts.sending(sent);
  drafts.edit(sent, { title: "New", text: "two" });
  drafts.observe(sent);
  drafts.settled(cell.id, true);
  expect(drafts.reviews().size).toBe(0);
  drafts.sending({ ...sent, title: "New", text: "two" });
  drafts.settled(cell.id, false);
  expect(open().recover(sent)).toMatchObject({ title: "New", text: "two" });
});

it("detects edits made in a focused editor that still shows an older version", () => {
  const drafts = open();
  drafts.edit({ ...cell, text: "remote" }, { text: "mine" }, "original");
  expect(drafts.reviews().get(cell.id)?.remote.text).toBe("remote");
  drafts.discard(cell.id);
});
