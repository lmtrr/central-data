// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { notebookDrafts } from "./drafts";

const cell = { id: "a", title: "Title", text: "original" };
const open = (connection = "local") => notebookDrafts(connection, "note", vi.fn());

it("keeps the confirmed merge base when a second edit already reached disk", () => {
  const drafts = open();
  drafts.edit(cell, { text: "first" });
  drafts.sending(cell);
  drafts.edit(cell, { text: "second" });
  drafts.flush();
  drafts.settled("a", true);
  const next = open();
  expect(next.recover({ ...cell, text: "remote" }).text).toBe("second");
  expect(next.reviews().get("a")?.base?.text).toBe("first");
});

it("does not overwrite a reopened draft when an older save confirms its base", () => {
  const first = open();
  first.edit(cell, { text: "sent" });
  first.sending(cell);
  first.edit(cell, { text: "pending" });
  first.flush();
  const second = open();
  second.edit(second.recover(cell), { text: "newest" });
  second.flush();
  first.settled("a", true);
  expect(open().recover(cell).text).toBe("newest");
});

it.each([true, false])("protects a reopened tab from a pending edit when the old save returns %s", success => {
  const previous = open();
  previous.edit(cell, { text: "sent" });
  previous.sending(cell);
  previous.edit(cell, { text: "pending" });
  const current = open();
  current.edit(current.recover(cell), { text: "newer" });
  current.flush();
  previous.settled("a", success);
  previous.flush();
  expect(open().recover(cell).text).toBe("newer");
});

it("checks a revert after an unconfirmed write instead of discarding it as clean", () => {
  const drafts = open();
  drafts.edit(cell, { text: "unconfirmed" });
  drafts.sending(cell);
  drafts.settled("a", false);
  drafts.edit(cell, { text: cell.text });
  expect(drafts.sending(cell)?.local.text).toBe("original");
  drafts.settled("a", true);
  expect(drafts.has("a")).toBe(false);
});

it("stores the reviewed server version before a retry can lose its reply", () => {
  const drafts = open();
  drafts.edit(cell, { text: "mine" });
  drafts.flush();
  drafts.observe({ ...cell, text: "theirs" });
  drafts.acceptLocal("a");
  drafts.sending(cell);
  const reopened = open();
  reopened.recover(cell);
  expect(reopened.reviews().get("a")?.base?.text).toBe("theirs");
});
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

it("does not overwrite another tab after a failed first write and clears the warning after confirmation", () => {
  const previous = open();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
  try {
    previous.edit(cell, { text: "sent" });
    previous.sending(cell);
    const current = open();
    current.edit(cell, { text: "newer" });
    current.flush();
    previous.flush();
    previous.settled("a", true);
    const close = new Event("central-data:flush-drafts", { cancelable: true });
    previous.flush(close);
    expect(close.defaultPrevented).toBe(false);
    expect(open().recover(cell).text).toBe("newer");
  } finally { write.mockRestore(); }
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

it("closes a recovered review when the save of the closed tab reaches the server", () => {
  const closed = open();
  closed.edit(cell, { text: "sent" });
  closed.sending(cell);
  const matched = vi.fn();
  const drafts = notebookDrafts("local", "note", vi.fn(), matched);
  drafts.recover(cell);
  expect(drafts.reviews().size).toBe(1);
  drafts.observe({ ...cell, text: "sent" });
  expect(drafts.reviews().size).toBe(0);
  expect(drafts.has("a")).toBe(false);
  expect(matched).toHaveBeenCalledWith("a", { title: "Title", text: "sent" });
  expect(open().recover(cell).text).toBe("original");
});

it("recovers the draft in memory before the stored copy and keeps its base", () => {
  const drafts = open();
  drafts.edit(cell, { text: "stored" });
  drafts.flush();
  drafts.edit(cell, { text: "newest" });
  expect(drafts.recover({ ...cell, text: "theirs" }).text).toBe("newest");
  expect(drafts.reviews().get("a")).toMatchObject({ base: { text: "original" }, remote: { text: "theirs" } });
});

it("drops a draft without a review when the cell comes back with the same text", () => {
  const drafts = open();
  drafts.edit(cell, { text: "mine" });
  expect(drafts.recover({ ...cell, text: "mine" }).text).toBe("mine");
  expect(drafts.reviews().size).toBe(0);
  expect(drafts.has("a")).toBe(false);
});

it("drops an unconfirmed draft when the server copy shows that the save worked", () => {
  const matched = vi.fn();
  const drafts = notebookDrafts("local", "note", vi.fn(), matched);
  drafts.edit(cell, { text: "sent" });
  drafts.sending(cell);
  drafts.settled("a", false, "timeout");
  drafts.observe({ ...cell, text: "sent" });
  expect(drafts.unconfirmed().size).toBe(0);
  expect(drafts.has("a")).toBe(false);
  expect(matched).toHaveBeenCalledWith("a", { title: "Title", text: "sent" });
});

it("keeps an edit back to the old text while a save of a newer text runs", () => {
  const drafts = open();
  drafts.edit(cell, { text: "sent" });
  drafts.sending(cell);
  drafts.edit(cell, { text: cell.text });
  drafts.settled("a", true);
  expect(drafts.has("a")).toBe(true);
  expect(drafts.sending({ ...cell, text: "sent" })).toEqual({
    expected: { title: "Title", text: "sent" }, local: { title: "Title", text: "original" },
  });
});

it("drops the draft and its stored copy when an edit restores the old text", () => {
  const drafts = open();
  drafts.edit(cell, { text: "typed" });
  drafts.flush();
  drafts.edit(cell, { text: cell.text });
  expect(drafts.has("a")).toBe(false);
  expect(localStorage).toHaveLength(0);
});

it("ignores a stored draft that is damaged and warns only for unreadable text", () => {
  const stored = (raw: string) => {
    localStorage.clear();
    const drafts = open();
    drafts.edit(cell, { text: "typed" });
    drafts.flush();
    localStorage.setItem(localStorage.key(0)!, raw);
    const warn = vi.fn();
    const next = notebookDrafts("local", "note", warn);
    return [next.recover(cell).text, next.has("a"), next.missing([]), warn.mock.calls.length];
  };
  for (const raw of ["null", "{}", '{"title":"T"}', '{"text":"x"}']) {
    expect(stored(raw), raw).toEqual(["original", false, [], 0]);
  }
  expect(stored("{")).toEqual(["original", false, [], 1]);
});

it("recovers a stored draft of an old version that has no base", () => {
  const drafts = open();
  drafts.edit(cell, { text: "typed" });
  drafts.flush();
  localStorage.setItem(localStorage.key(0)!, '{"title":"Title","text":"typed","base":{"title":"Title"}}');
  const next = open();
  expect(next.recover(cell).text).toBe("typed");
  expect(next.reviews().get("a")?.base).toBeUndefined();
});

it("ignores the answer of a save that this note did not start", () => {
  const drafts = open();
  drafts.edit(cell, { text: "typed" });
  drafts.settled("a", true);
  drafts.settled("b", false);
  expect(drafts.sending(cell)?.expected.text).toBe("original");
  expect(drafts.unconfirmed().size).toBe(0);
});

it("deletes a stored copy that is the same as the server copy", () => {
  const drafts = open();
  drafts.edit(cell, { text: "typed" });
  drafts.flush();
  const reopened = open();
  reopened.recover({ ...cell, text: "typed" });
  expect([reopened.has("a"), reopened.reviews().size, localStorage.length]).toEqual([false, 0, 0]);
});

it("shows the newest local text in an open review", () => {
  const drafts = open();
  drafts.edit(cell, { text: "mine" });
  drafts.observe({ ...cell, text: "theirs" });
  drafts.edit(cell, { text: "mine, too" });
  expect(drafts.reviews().get("a")).toMatchObject({ remote: { text: "theirs" }, local: { text: "mine, too" } });
});

it("stores the last edit of a cell that another client removed, before the write delay ends", () => {
  const drafts = open();
  drafts.edit(cell, { text: "typed" });
  drafts.missing([]);
  expect(open().missing([])).toEqual([{ id: "a", title: "Title", text: "typed" }]);
});

it("restores a removed text for review and stores it, but does not replace an existing draft", () => {
  const drafts = open();
  expect(drafts.restore(cell, { title: "Title", text: "old copy" })).toBe(true);
  expect(drafts.reviews().get("a")).toMatchObject({ recovered: true, local: { text: "old copy" } });
  expect(open().recover(cell).text).toBe("old copy");
  expect(drafts.restore(cell, { title: "Title", text: "older copy" })).toBe(false);
  expect(drafts.recover(cell).text).toBe("old copy");
});
