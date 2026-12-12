import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { archiveRevision, clearRevisions, revisions } from "./history";

it("keeps the last 20 distinct versions in save order and separates notes", async () => {
  for (let i = 0; i < 22; i++) {
    await archiveRevision("note", "a", { title: "Cell", text: String(i), replacedAt: i });
  }
  await archiveRevision("note", "a", { title: "Cell", text: "21", replacedAt: 22 });
  const list = await revisions("note", "a");
  expect(list).toHaveLength(20);
  expect(list[0].text).toBe("21");
  expect(list.at(-1)?.text).toBe("2");
  expect(await revisions("other", "a")).toEqual([]);
  await clearRevisions("note", "a");
  expect(await revisions("note", "a")).toEqual([]);
});
