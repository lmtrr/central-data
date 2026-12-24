import { describe, expect, it } from "vitest";
import { applyLiveEvent } from "./live";
import type { ZeppelinParagraph } from "./types";

const P1: ZeppelinParagraph = { id: "p1", text: "%spark\nval a = 1", status: "FINISHED" };
const P2: ZeppelinParagraph = { id: "p2", text: "%sql\nselect 1", status: "READY" };
const P3: ZeppelinParagraph = { id: "p3", text: "%md\nhi", status: "READY" };
const clean = () => false;

describe("live events of a note", () => {
  it("appends streamed output to the right output block", () => {
    let ps = applyLiveEvent([P1, P2], { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p2", index: 0, data: "row 1\n" } }, clean);
    ps = applyLiveEvent(ps, { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p2", index: 0, data: "row 2\n" } }, clean);
    ps = applyLiveEvent(ps, { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p2", index: 1, data: "x" } }, clean);
    expect(ps[1].results?.msg).toEqual([{ type: "TEXT", data: "row 1\nrow 2\n" }, { type: "TEXT", data: "x" }]);
    expect(ps[0]).toBe(P1);
  });

  it("shows a waiting cell as running when its output arrives", () => {
    const append = { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p1", index: 0, data: "step 1\n" } } as const;
    const statusAfter = (status: string) => applyLiveEvent([{ ...P1, status }], append, clean)[0].status;
    expect(statusAfter("PENDING")).toBe("RUNNING");
    expect(statusAfter("FINISHED")).toBe("FINISHED");
  });

  it("keeps the output that arrived before the running status, but not the output of the run before", () => {
    const running = { op: "PARAGRAPH", data: { paragraph: { ...P1, status: "RUNNING" } } } as const;
    const append = { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p1", index: 0, data: "line 1\n" } } as const;
    const early = applyLiveEvent([{ ...P1, status: "PENDING" }], append, clean);
    expect(applyLiveEvent(early, running, clean)[0].results?.msg).toEqual([{ type: "TEXT", data: "line 1\n" }]);
    const finished = { ...P1, results: { msg: [{ type: "TEXT", data: "old" }] } };
    expect(applyLiveEvent([finished], running, clean)[0].results).toBeUndefined();
  });

  it("keeps the first line when the reset of the output and the line come as one event before the running status", () => {
    const running = { op: "PARAGRAPH", data: { paragraph: { ...P1, status: "RUNNING" } } } as const;
    const update = { op: "PARAGRAPH_UPDATE_OUTPUT", data: { paragraphId: "p1", index: 0, type: "TEXT", data: "line 0\n" } } as const;
    const early = applyLiveEvent([{ ...P1, status: "PENDING" }], update, clean);
    expect(applyLiveEvent(early, running, clean)[0].results?.msg).toEqual([{ type: "TEXT", data: "line 0\n" }]);
  });

  it("ignores output that arrives after the end of the run", () => {
    const finished = { ...P1, results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "one\ntwo\n" }] } };
    const late = { op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "p1", index: 0, data: "two\n" } } as const;
    expect(applyLiveEvent([finished], late, clean)[0].results).toEqual(finished.results);
  });

  it("replaces an output block on an update", () => {
    const withText = { ...P1, results: { msg: [{ type: "TEXT", data: "old" }] } };
    const ps = applyLiveEvent([withText], { op: "PARAGRAPH_UPDATE_OUTPUT", data: { paragraphId: "p1", index: 0, type: "TABLE", data: "a\tb\n1\t2" } }, clean);
    expect(ps[0].results?.msg).toEqual([{ type: "TABLE", data: "a\tb\n1\t2" }]);
  });

  it("takes the paragraph of the server, but keeps a title and a text that are not saved", () => {
    const server: ZeppelinParagraph = { id: "p1", title: "server", text: "server text", status: "RUNNING" };
    const event = { op: "PARAGRAPH", data: { paragraph: server } } as const;
    expect(applyLiveEvent([P1], event, clean)[0]).toEqual(server);
    const dirty = applyLiveEvent([{ ...P1, title: "mine" }], event, (id) => id === "p1")[0];
    expect(dirty).toMatchObject({ title: "mine", text: P1.text, status: "RUNNING" });
  });

  it("adds, removes and moves paragraphs", () => {
    const added = applyLiveEvent([P1, P2], { op: "PARAGRAPH_ADDED", data: { paragraph: P3, index: 1 } }, clean);
    expect(added.map((p) => p.id)).toEqual(["p1", "p3", "p2"]);
    expect(applyLiveEvent(added, { op: "PARAGRAPH_ADDED", data: { paragraph: P3, index: 0 } }, clean)).toBe(added);
    const moved = applyLiveEvent(added, { op: "PARAGRAPH_MOVED", data: { id: "p1", index: 2 } }, clean);
    expect(moved.map((p) => p.id)).toEqual(["p3", "p2", "p1"]);
    const removed = applyLiveEvent(moved, { op: "PARAGRAPH_REMOVED", data: { id: "p2" } }, clean);
    expect(removed.map((p) => p.id)).toEqual(["p3", "p1"]);
  });
});
