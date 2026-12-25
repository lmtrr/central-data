// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import type { Connection } from "./connections/types";
import { requestRefresh } from "./refresh";
import { upsertConnection } from "./connections/changes";
import { queryClient } from "./views/spark/query";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./sidecar", () => ({ callSidecar: api }));

const connection: Connection = { id: "c1", name: "Mine", type: "yarn", url: "http://old", authType: "none" };

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it("gives an edit of a connection to its open view and does not mount the view again", async () => {
  api.mockRejectedValue("HTTP 500");
  store.get.mockResolvedValue({
    connections: [connection], activeTab: "conn:c1",
    tabs: [{ key: "conn:c1", kind: "connection", title: "Mine", connectionType: "yarn" }],
  });
  const { container } = render(() => <App />);
  const pane = () => container.querySelector(".editor-pane.active")!;
  await waitFor(() => expect(pane().textContent).toContain("HTTP 500"));
  const view = pane().firstElementChild;

  upsertConnection({ ...connection, url: "http://new" });
  requestRefresh("conn:c1");

  await waitFor(() => expect(api).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ baseUrl: "http://new" }), "c1"));
  expect(pane().firstElementChild).toBe(view);

  upsertConnection({ ...connection, enabled: false });
  expect(pane().textContent).toContain('"Mine" is disabled.');

  upsertConnection({ ...connection, enabled: true });
  expect(pane().textContent).not.toContain("is disabled");
});
