import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dispatchSidecarNotification } from "../sidecarEvents";
import { openLiveSession } from "./live";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const sendNote = (id: string) => dispatchSidecarNotification({
  method: "zeppelin.live.event",
  params: { sessionId: "session", op: "NOTE", data: { note: { id, paragraphs: [] } } },
});

function sidecar(onOpen?: () => void) {
  const close = vi.fn();
  async function call<T>(method: string) {
    if (method === "zeppelin.live.open") onOpen?.();
    if (method === "zeppelin.live.close") close();
    return { sessionId: "session" } as T;
  }
  return { call, close };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("returns to polling when the socket opens but the requested note never arrives", async () => {
  const api = sidecar();
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  sendNote("another-note");
  vi.advanceTimersByTime(15_000);
  expect(event).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "CLOSED" }));
  session?.close();
  expect(api.close).toHaveBeenCalledOnce();
  sendNote("n");
  expect(event).toHaveBeenCalledOnce();
});

it("keeps a quiet session open if its note arrived before the open response", async () => {
  const api = sidecar(() => sendNote("n"));
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  vi.advanceTimersByTime(60_000);
  expect(event).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "NOTE" }));
  expect(api.close).not.toHaveBeenCalled();
  session?.close();
});

it("cancels the timeout when the tab closes during startup", async () => {
  const api = sidecar();
  const event = vi.fn();
  const session = await openLiveSession(api.call, "n", event);
  session?.close();
  vi.advanceTimersByTime(60_000);
  expect(event).not.toHaveBeenCalled();
  expect(api.close).toHaveBeenCalledOnce();
});
