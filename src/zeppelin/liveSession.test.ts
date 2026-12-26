import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dispatchSidecarNotification } from "../sidecarEvents";
import { openLiveSession } from "./live";

const callSidecar = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../sidecar", () => ({ callSidecar }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const sendNote = (id: string) => dispatchSidecarNotification({
  method: "zeppelin.live.event",
  params: { sessionId: "session", op: "NOTE", data: { note: { id, paragraphs: [] } } },
});

function sidecar(onOpen?: () => void) {
  async function call<T>(method: string) {
    if (method === "zeppelin.live.open") onOpen?.();
    return { sessionId: "session" } as T;
  }
  return { call };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); callSidecar.mockClear(); });

it("delivers a refusal that arrives before the answer of open", async () => {
  const refusal = { op: "CLOSED", data: { refusedOrigin: "http://10.0.0.5:8080" } };
  const api = sidecar(() => dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "session", ...refusal },
  }));
  const event = vi.fn();
  expect(await openLiveSession(api.call, "n", event)).toBeNull();
  expect(event).toHaveBeenCalledExactlyOnceWith(refusal);
});

it("releases listeners and stops the handshake timer when the server closes first", async () => {
  const api = sidecar();
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "session", op: "CLOSED", data: {} } });
  sendNote("n");
  vi.advanceTimersByTime(16000);
  session?.close();
  expect(event.mock.calls.map(([e]) => e.op)).toEqual(["CLOSED"]);
  expect(callSidecar).toHaveBeenCalledExactlyOnceWith("zeppelin.live.close", { sessionId: "session" });
});

it("merges a burst of output before the final status without mixing blocks", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  const send = (op: string, data: unknown) => dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "session", op, data },
  });
  const block = { paragraphId: "a", index: 0 };
  send("PARAGRAPH_UPDATE_OUTPUT", { ...block, data: "start", type: "TEXT" });
  for (let i = 0; i < 1000; i++) send("PARAGRAPH_APPEND_OUTPUT", { ...block, data: "." });
  expect(event).not.toHaveBeenCalled();
  vi.advanceTimersByTime(50);
  expect(event).toHaveBeenCalledExactlyOnceWith({
    op: "PARAGRAPH_UPDATE_OUTPUT", data: { ...block, type: "TEXT", data: "start" + ".".repeat(1000) },
  });
  send("PARAGRAPH_APPEND_OUTPUT", { ...block, index: 1, data: "next" });
  send("PARAGRAPH", { paragraph: { id: "a", status: "FINISHED" } });
  expect(event.mock.calls.map(([e]) => e.op)).toEqual(["PARAGRAPH_UPDATE_OUTPUT", "PARAGRAPH_APPEND_OUTPUT", "PARAGRAPH"]);
  session?.close();
});

it("keeps the output of different cells and of different blocks apart", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  for (const [paragraphId, index, data] of [["a", 0, "1"], ["b", 0, "2"], ["b", 1, "3"], ["b", 1, "4"], ["a", 0, "5"]]) dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "session", op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId, index, data } },
  });
  vi.advanceTimersByTime(50);
  session?.close();
  expect(event.mock.calls.map(([{ data }]) => [data.paragraphId, data.index, data.data]))
    .toEqual([["a", 0, "1"], ["b", 0, "2"], ["b", 1, "34"], ["a", 0, "5"]]);
});

it("replaces output that waits when the server resets the block", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  const reset = { op: "PARAGRAPH_UPDATE_OUTPUT", data: { paragraphId: "a", index: 0, type: "TEXT", data: "new" } };
  for (const change of [{ op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "a", index: 0, data: "old" } }, reset]) {
    dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "session", ...change } });
  }
  vi.advanceTimersByTime(50);
  session?.close();
  expect(event).toHaveBeenCalledExactlyOnceWith(reset);
});

it("gives no output that waits after close", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "session", op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "a", index: 0, data: "x" } },
  });
  session?.close();
  vi.advanceTimersByTime(50);
  expect(event).not.toHaveBeenCalled();
});

it("ignores the events of another session, also before the answer of open", async () => {
  const other = () => dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "other", op: "PROGRESS", data: { id: "a", progress: 5 } },
  });
  const event = vi.fn();
  const session = await openLiveSession(sidecar(other).call, "n", event);
  other();
  session?.close();
  expect(event).not.toHaveBeenCalled();
});

it("drops delayed completion answers and skips new requests after close", async () => {
  const request = vi.fn(async () => [{ name: "old", value: "old" }]);
  const api = async <T>(method: string) => (method === "zeppelin.live.complete" ? await request() : { sessionId: "s" }) as T;
  const session = await openLiveSession(api, "n", vi.fn());
  const pending = session!.complete("a", "o", 1);
  session!.close();
  expect(await pending).toEqual([]);
  expect(await session!.complete("a", "o", 1)).toEqual([]);
  expect(request).toHaveBeenCalledOnce();
});

it("ignores invalid output positions without replacing a buffered chunk", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  for (const index of [0, -1, 0.5, "1", Number.MAX_SAFE_INTEGER]) dispatchSidecarNotification({
    method: "zeppelin.live.event", params: { sessionId: "session", op: "PARAGRAPH_APPEND_OUTPUT", data: { paragraphId: "a", index, data: "x" } },
  });
  vi.advanceTimersByTime(50);
  session?.close();
  expect(event).toHaveBeenCalledOnce();
});

it("returns to polling when the socket opens but the requested note never arrives", async () => {
  const api = sidecar();
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  sendNote("another-note");
  vi.advanceTimersByTime(15_000);
  expect(event).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "CLOSED" }));
  session?.close();
  expect(callSidecar).toHaveBeenCalledExactlyOnceWith("zeppelin.live.close", { sessionId: "session" });
  sendNote("n");
  expect(event).toHaveBeenCalledOnce();
});

it("keeps a quiet session open if its note arrived before the open response", async () => {
  const api = sidecar(() => sendNote("n"));
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  vi.advanceTimersByTime(60_000);
  expect(event).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "NOTE" }));
  expect(callSidecar).not.toHaveBeenCalled();
  session?.close();
});

it("cancels the timeout when the tab closes during startup", async () => {
  const api = sidecar();
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  session?.close();
  vi.advanceTimersByTime(60_000);
  expect(event).not.toHaveBeenCalled();
  expect(callSidecar).toHaveBeenCalledExactlyOnceWith("zeppelin.live.close", { sessionId: "session" });
});

it("drops a session when the sidecar stops before the open response arrives", async () => {
  const api = sidecar(() => dispatchSidecarNotification({ method: "sidecar.exit", params: {} }));
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  sendNote("n");
  session?.close();
  expect(session).toBeNull();
  expect(event).not.toHaveBeenCalled();
});

it("ignores output and progress tagged with a different notebook", async () => {
  const event = vi.fn();
  const session = await openLiveSession(sidecar().call, "n", event);
  for (const op of ["PROGRESS", "PARAGRAPH_APPEND_OUTPUT"]) {
    dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
      sessionId: "session", op, data: { noteId: "other", paragraphId: "a", index: 0, data: "wrong" },
    } });
  }
  vi.advanceTimersByTime(50);
  session?.close();
  expect(event).not.toHaveBeenCalled();
});

it("saves the values of the note forms in its own session", async () => {
  const api = vi.fn(async () => ({ sessionId: "s" }));
  const session = await openLiveSession(api as <T>() => Promise<T>, "n", vi.fn());
  await session!.saveNoteParams({ city: "Hue" });
  expect(api).toHaveBeenLastCalledWith("zeppelin.live.noteParams", { sessionId: "s", params: { city: "Hue" } });
  session!.close();
});
