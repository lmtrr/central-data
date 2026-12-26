import { describe, expect, it } from "vitest";
import { reconcileNote, takeServerText } from "./serverCopy";

describe("reconcileNote", () => {
  const p = (id: string, extra: Record<string, unknown> = {}) => ({ id, ...extra }) as never;
  it("drops removed, adds new, keeps server order, updates status, keeps dirty text", () => {
    const local = [
      p("a", { status: "READY", text: "local a" }),
      p("b", { status: "READY", text: "local b" }),
      p("gone", { status: "READY" }),
    ];
    const server = [
      p("b", { status: "FINISHED", text: "server b" }),
      p("new", { status: "READY", text: "server new" }),
      p("a", { status: "RUNNING", text: "server a" }),
    ];
    const out = reconcileNote(local, server, new Set(["a"]));
    expect(out.map((x) => x.id)).toEqual(["b", "new", "a"]);
    expect(out[0].status).toBe("FINISHED");
    expect(out[0].text).toBe("server b");
    expect(out[2].status).toBe("RUNNING");
    expect(out[2].text).toBe("local a");
  });
});

describe("takeServerText", () => {
  it("keeps local text when a local edit happened after the fetch started", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 1, savedRev: 1 })).toBe(false);
  });
  it("keeps local text while a save is unsaved", () => {
    expect(takeServerText({ localRev: 2, savedRev: 1 }, { localRev: 2, savedRev: 1 })).toBe(false);
  });
  it("keeps local text when a save completed after the fetch started", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 2, savedRev: 1 })).toBe(false);
  });
  it("takes the server text when nothing changed locally since the fetch", () => {
    expect(takeServerText({ localRev: 2, savedRev: 2 }, { localRev: 2, savedRev: 2 })).toBe(true);
    expect(takeServerText({ localRev: 0, savedRev: 0 }, { localRev: 0, savedRev: 0 })).toBe(true);
  });
});
