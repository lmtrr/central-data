// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MenuItem } from "../../components/PopupMenu";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { LABELS } from "../../spark/labels";
import { queryClient } from "./query";
import { ConsolePane, JobsPane, StagesPane } from "./panes";
import SparkConnectionView from "./SparkConnectionView";

const call = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn());
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../../contextmenu", () => ({
  copyText: vi.fn(),
  openContextMenu: (_event: Event, items: MenuItem[]) => { menus.items = items; },
}));

const conn: Connection = { id: "s", name: "s", type: "spark-history", url: "http://s", authType: "none" };
const app: SparkApplication = { id: "app-1", name: "job", attempts: [{ attemptId: "2", completed: false }] };

beforeEach(() => call.mockReset());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

it("updates the details of the selected stage after a refresh", async () => {
  let inputBytes = 1024;
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 7, attemptId: 0, name: "scan", status: "RUNNING", numTasks: 4, numCompleteTasks: 1, inputBytes }] : []));
  const { container } = render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  await waitFor(() => expect(container.querySelector(".kv-grid")?.textContent).toContain("1.0 KiB"));
  inputBytes = 2048;
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await waitFor(() => expect(container.querySelector(".kv-grid")?.textContent).toContain("2.0 KiB"));
});

it("opens the Spark UI at the last attempt of the application", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.applications" ? [app] : []));
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.contextMenu(await screen.findByText("job"));
  menus.items.find((item) => item.label === "Open in Spark UI")!.onClick!();
  expect(openUrl).toHaveBeenCalledWith("http://s/history/app-1/2/");
});

it("follows a log without a second request while the first one is open", async () => {
  vi.useFakeTimers();
  let open = 0;
  let most = 0;
  call.mockImplementation(async (method: string) => {
    if (method === "spark.executors") return [{ id: "1", executorLogs: { stderr: "x" } }];
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    open--;
    return { start: 0, end: 3, total: 3, text: "abc" };
  });
  render(() => <ConsolePane conn={() => conn} app={app} />);
  await vi.advanceTimersByTimeAsync(6000);
  fireEvent.click(screen.getByText("Follow"));
  await vi.advanceTimersByTimeAsync(11000);
  expect(most).toBe(1);
});

it("shows nothing selected when the selected job is gone after a refresh", async () => {
  let jobs = [{ id: 3, name: "count", status: "RUNNING", stageIds: [], numTasks: 1, numCompletedTasks: 0 }];
  call.mockImplementation(async (method: string) => (method === "spark.jobs" ? jobs : []));
  render(() => <JobsPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("count"));
  await waitFor(() => expect(screen.queryByText(LABELS.nothingSelected)).toBeNull());
  jobs = [];
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await screen.findByText(LABELS.nothingSelected);
});

it("selects the stage of a jump", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 7, attemptId: 0, name: "scan", status: "COMPLETE", numTasks: 4, numCompleteTasks: 4, inputBytes: 1024 }] : []));
  const onJumped = vi.fn();
  const { container } = render(() => <StagesPane conn={() => conn} app={app} jumpTo={() => 7} onJumped={onJumped} />);
  await waitFor(() => expect(container.querySelector(".kv-grid")?.textContent).toContain("1.0 KiB"));
  expect(onJumped).toHaveBeenCalled();
});

it("continues from the end of the log when follow starts", async () => {
  const offsets: unknown[] = [];
  call.mockImplementation(async (method: string, params: { offset?: number }) => {
    if (method === "spark.executors") return [{ id: "1", executorLogs: { stderr: "x" } }];
    if (method !== "spark.logs") return null;
    offsets.push(params.offset);
    return { start: 0, end: 3, total: 3, text: "abc" };
  });
  render(() => <ConsolePane conn={() => conn} app={app} />);
  await screen.findByText("abc");
  fireEvent.click(screen.getByText("Follow"));
  await waitFor(() => expect(offsets).toEqual([undefined, 3]));
});
