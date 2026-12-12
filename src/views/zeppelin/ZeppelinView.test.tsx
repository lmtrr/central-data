// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { headerActions } from "../../breadcrumb";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  api.mockReset();
});

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;

it("keeps Run all locked until the server confirms the execution state", async () => {
  const jobs = Promise.withResolvers<unknown>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", text: "1" }] };
    if (method === "zeppelin.note.runAll") run();
    if (method === "zeppelin.note.jobs") return jobs.promise;
    return null;
  });
  setState({ activeTab: "test:n" });
  const { container } = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await waitFor(() => expect(container.querySelector(".pg-glyph")).toBeTruthy());
  const button = container.querySelector(".run-all")!;
  fireEvent.click(button);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.note.jobs")).toBe(true));
  fireEvent.click(button);
  jobs.resolve({ isRunning: true, paragraphs: [{ id: "a", status: "RUNNING" }] });
  await waitFor(() => expect(container.querySelector(".pg-glyph")?.getAttribute("title")).toBe("Cancel"));
  expect(run).toHaveBeenCalledOnce();
});

it("runs a READY cell only once while its save is pending", async () => {
  const save = Promise.withResolvers<void>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", status: "READY", text: "1" }] };
    if (method === "zeppelin.paragraph.update") return save.promise;
    if (method === "zeppelin.paragraph.run") run();
    return null;
  });
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
  const view = EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
  view.dispatch({ changes: { from: 0, insert: "2 + " } });
  const button = container.querySelector(".pg-glyph")!;
  expect(button.getAttribute("title")).toBe("Run paragraph");
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.update")).toBe(true));
  expect(run).not.toHaveBeenCalled();
  save.resolve();
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(button.getAttribute("title")).toBe("Cancel");
});
