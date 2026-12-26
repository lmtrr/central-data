// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { MenuItem } from "../../components/PopupMenu";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import { clearMessages, messages } from "../../status";
import { setSetting, setting } from "../../store";
import { pendingAppSelection, requestAppSelection } from "../../viewRequests";
import { queryClient } from "./query";
import ConsolePane from "./ConsolePane";
import EnvironmentPane from "./EnvironmentPane";
import ExecutorsPane from "./ExecutorsPane";
import InfoPane from "./InfoPane";
import JobsPane from "./JobsPane";
import StagesPane from "./StagesPane";
import SparkConnectionView from "./SparkConnectionView";
import SqlPane, { metricParts } from "./SqlPane";

const call = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn());
const copyText = vi.hoisted(() => vi.fn(async () => {}));
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../../contextmenu", () => ({
  copyText,
  openContextMenu: (_event: Event, items: MenuItem[]) => { menus.items = items; },
}));

vi.mock("@viz-js/viz", () => ({ instance: async () => ({ renderSVGElement: (dot: string) => new DOMParser().parseFromString(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="cluster"><title>${/cluster_stage_\d+/.exec(dot)?.[0]}</title></g></svg>`,
  "image/svg+xml").documentElement }) }));

const conn: Connection = { id: "s", name: "s", type: "spark-history", url: "http://s", authType: "none" };
const app: SparkApplication = { id: "app-1", name: "job", attempts: [{ attemptId: "2", completed: false }] };

beforeEach(() => { call.mockReset(); });
afterEach(() => { cleanup(); queryClient.clear(); clearMessages(); vi.useRealTimers(); });

it("updates the details of the selected stage after a refresh", async () => {
  let inputBytes = 1024;
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 7, attemptId: 0, name: "scan", status: "RUNNING", numTasks: 4, numCompleteTasks: 1, inputBytes }] : []));
  const { container } = render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  await waitFor(() => expect(container.querySelector(".detail-grid")?.textContent).toContain("1.0 KiB"));
  inputBytes = 2048;
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await waitFor(() => expect(container.querySelector(".detail-grid")?.textContent).toContain("2.0 KiB"));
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

it("sends the addresses of the log servers only with the request for a log", async () => {
  const urls = { masterUrl: "http://m:8080", nodeManagerUrl: "http://n:8042", jobHistoryUrl: "http://h:19888" };
  call.mockImplementation(async (method: string) => (method === "spark.executors"
    ? [{ id: "1", executorLogs: { stderr: "x" } }] : { start: 0, end: 3, total: 3, text: "abc" }));
  render(() => <ConsolePane conn={() => ({ ...conn, ...urls })} app={app} />);
  await waitFor(() => expect(call.mock.calls.map(([method]) => method)).toEqual(["spark.executors", "spark.logs"]));
  const [[, executors], [, logs]] = call.mock.calls;
  expect(Object.keys(executors).filter((key) => key in urls)).toEqual([]);
  expect(logs).toMatchObject(urls);
});

it("closes the pane of a job that is gone after a refresh", async () => {
  let jobs = [{ id: 3, name: "count", status: "RUNNING", stageIds: [], numTasks: 1, numCompletedTasks: 0 }];
  call.mockImplementation(async (method: string) => (method === "spark.jobs" ? jobs : []));
  render(() => <JobsPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("count"));
  await screen.findByTitle("Close details");
  jobs = [];
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await waitFor(() => expect(screen.queryByTitle("Close details")).toBeNull());
  jobs = [{ id: 3, name: "count", status: "RUNNING", stageIds: [], numTasks: 1, numCompletedTasks: 0 }];
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await screen.findByText("count");
  expect(screen.queryByTitle("Close details")).toBeNull();
});

it("selects the stage of a jump", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 7, attemptId: 0, name: "scan", status: "COMPLETE", numTasks: 4, numCompleteTasks: 4, inputBytes: 1024 }] : []));
  const onJumped = vi.fn();
  const { container } = render(() => <StagesPane conn={() => conn} app={app} jumpTo={() => 7} onJumped={onJumped} />);
  await waitFor(() => expect(container.querySelector(".detail-grid")?.textContent).toContain("1.0 KiB"));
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

const FAILED_STAGE = {
  id: 7, attemptId: 0, name: "scan", status: "FAILED", numTasks: 900, numCompleteTasks: 3,
  failureReason: "Job aborted: java.io.IOException: disk is full\n\tat a.B",
};
const SECOND_ATTEMPT = { ...FAILED_STAGE, attemptId: 1, name: "second scan" };

it("shows why a stage failed, in the stage and in its job", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.stages") return [FAILED_STAGE];
    return method === "spark.jobs" ? [{ id: 3, name: "count", status: "FAILED", stageIds: [7], numTasks: 1, numCompletedTasks: 0 }] : [];
  });
  render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  await screen.findByText(/Job aborted: java.io.IOException: disk is full$/);
  cleanup();
  render(() => <JobsPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("count"));
  await screen.findByText(/Job aborted: java.io.IOException: disk is full$/);
});

it("tells the attempts of a stage apart in the list and in the details", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.stages" ? [FAILED_STAGE, SECOND_ATTEMPT] : []));
  render(() => <StagesPane conn={() => conn} app={app} />);
  await screen.findByRole("cell", { name: "7" });
  fireEvent.click(screen.getByRole("cell", { name: "7.1" }));
  expect((await screen.findByText("Attempt ID")).nextElementSibling?.textContent).toBe("1");
});

it("names the attempt of each failure of a job", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.stages") return [FAILED_STAGE, SECOND_ATTEMPT];
    return method === "spark.jobs" ? [{ id: 3, name: "count", status: "FAILED", stageIds: [7], numTasks: 1, numCompletedTasks: 0 }] : [];
  });
  render(() => <JobsPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("count"));
  await screen.findByText("Stage 7.1:");
  screen.getByText("Stage 7:");
});

it("asks the server for the failed tasks and shows the error of the selected task", async () => {
  const task = (id: number, status: string) => ({ id, index: id, attempt: 0, status, duration: 5, executorId: "1", host: "node-1" });
  call.mockImplementation(async (method: string, params: { tasks?: string }) => {
    if (method === "spark.stages") return [FAILED_STAGE];
    if (method !== "spark.stage.tasks") return null;
    if (params.tasks === "failed") return [{ ...task(812, "FAILED"), errorMessage: "ValueError: bad record\n\tat x" }];
    return Array.from({ length: 500 }, (_, i) => task(i, "SUCCESS"));
  });
  render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
  await screen.findByText("500 of 900 tasks");
  fireEvent.change(screen.getByLabelText("Tasks to show"), { target: { value: "failed" } });
  fireEvent.click(await screen.findByText("ValueError: bad record"));
  expect((await screen.findByText("Task 812:")).parentElement!.textContent).toBe("Task 812: ValueError: bad record");
});

it("shows the description of a job and of a stage", async () => {
  call.mockImplementation(async (method: string) => method === "spark.jobs"
    ? [{ id: 3, name: "start at A.java:1", description: "orders batch = 4", stageIds: [], status: "SUCCEEDED" }]
    : [{ ...FAILED_STAGE, description: "read orders" }]);
  render(() => <JobsPane conn={() => conn} app={app} />);
  await screen.findByText("orders batch = 4");
  cleanup();
  render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  await screen.findByText("read orders");
});

it("shows the reason of a failed query", async () => {
  call.mockImplementation(async (method: string) => method === "spark.sql"
    ? [{ id: 10, status: "FAILED", description: "collect", duration: 5, runningJobIds: [], successJobIds: [], failedJobIds: [] }]
    : { nodes: [], errorMessage: "[DIVIDE_BY_ZERO] Division by zero.\n== SQL ==" });
  const { container } = render(() => <SqlPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("collect"));
  await waitFor(() => expect(container.querySelector("summary")?.textContent).toBe("Failure: [DIVIDE_BY_ZERO] Division by zero."));
});

it("does not count the skipped tasks of a job", async () => {
  call.mockImplementation(async (method: string) => method === "spark.jobs"
    ? [{ id: 3, name: "count", stageIds: [], status: "SUCCEEDED", numTasks: 5, numCompletedTasks: 1, numSkippedTasks: 4 }] : []);
  render(() => <JobsPane conn={() => conn} app={app} />);
  await screen.findByText("1/1");
});

it("marks a metric when the largest task is far from the median", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.stages") return [FAILED_STAGE];
    return method === "spark.stage.summary"
      ? { duration: [1, 2, 10, 11, 12], shuffleReadMetrics: { readBytes: [1, 2, 1024, 2048, 10240] }, diskBytesSpilled: [0, 0, 0, 0, 0] } : [];
  });
  const { container } = render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  fireEvent.click(screen.getByText("Distribution"));
  await screen.findByText(/Shuffle read of the largest task is 10.0 times the median/);
  expect([...container.querySelectorAll(".skewed")].map((cell) => cell.textContent)).toEqual(["10.0 KiB"]);
  expect(screen.queryByText("Disk spill")).toBeNull();
});

it.each([
  ["(min, med, max (stageId: taskId)):\n(1, 1.5, 2 (stage 3.0: task 4))", "1, 1.5, 2", "min, median, max: 1, 1.5, 2 (stage 3.0: task 4)"],
  ["\n(1, 1.5, 2)", "1, 1.5, 2", "min, median, max: 1, 1.5, 2"],
  ["total (min, med, max (stageId: taskId))\n5.0 KiB (1.0 KiB, 2.0 KiB, 2.0 KiB (stage 3.0: task 4))", "5.0 KiB",
    "min, median, max: 1.0 KiB, 2.0 KiB, 2.0 KiB (stage 3.0: task 4)"],
  ["1,000", "1,000", undefined],
])("splits the metric %j into its value and its spread", (value, total, spread) => {
  expect(metricParts({ name: "m", value })).toEqual({ total, spread });
});

it("opens the shown attempt from the graph of a stage", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.stages") return [FAILED_STAGE, SECOND_ATTEMPT];
    return method === "spark.dag.stage" ? { stages: [{ dot: "digraph G { subgraph cluster_stage_7 { } }" }], edges: [] } : [];
  });
  const onStageClick = vi.fn();
  render(() => <StagesPane conn={() => conn} app={app} onStageClick={onStageClick} />);
  fireEvent.click(await screen.findByText("second scan"));
  fireEvent.click(screen.getByText("DAG"));
  await waitFor(() => expect(document.querySelector("g.cluster")).not.toBeNull());
  fireEvent.click(document.querySelector("g.cluster")!);
  expect(onStageClick).toHaveBeenCalledWith(7, 1);
});

it("tells that Spark has no graph of a stage without tasks", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 9, attemptId: 0, name: "scan", status: "SKIPPED", numTasks: 2, numCompleteTasks: 0 }] : []));
  render(() => <StagesPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("scan"));
  fireEvent.click(screen.getByText("DAG"));
  await screen.findByText("Spark has no graph for a stage that did not start.");
  expect(call.mock.calls.map(([method]) => method)).not.toContain("spark.dag.stage");
});

it("shows the time since the start for a running application, and a dash for each unknown value", async () => {
  const running = { ...app, attempts: [{ attemptId: "", startTime: Date.now() - 90_000, endTime: null, duration: null, completed: false }] };
  call.mockImplementation(async (method: string) => (method === "spark.applications" ? [running] : []));
  const { container, unmount } = render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await screen.findByText("job");
  expect(container.querySelector("tbody")!.textContent).toContain("1 min 30 s");
  unmount();
  render(() => <InfoPane conn={() => conn} app={running} />);
  const value = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
  expect(["Duration", "End time", "Attempt ID"].map(value)).toEqual(["1 min 30 s", "—", "—"]);
});

it("shows the jobs of a query in the order of their numbers", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.sql"
    ? [{ id: 1, status: "COMPLETED", description: "collect", duration: 5, runningJobIds: [], successJobIds: [5, 10, 3], failedJobIds: [] }] : []));
  render(() => <SqlPane conn={() => conn} app={app} />);
  await screen.findByText("3, 5, 10");
});

it("shows the operators and the plan of a query, and goes to its job", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.sql") {
      return [{ id: 1, status: "COMPLETED", description: "collect", duration: 5, runningJobIds: [], successJobIds: [4], failedJobIds: [] }];
    }
    return method === "spark.sql.execution" ? {
      planDescription: "== Physical Plan ==",
      nodes: [{ nodeId: 1, nodeName: "Exchange", metrics: [{ name: "data size", value: "total (min, med, max (stageId: taskId))\n31.3 KiB (7.8 KiB, 7.8 KiB, 7.9 KiB (stage 0.0: task 2))" }] }],
    } : [];
  });
  const onJobClick = vi.fn();
  render(() => <SqlPane conn={() => conn} app={app} onJobClick={onJobClick} />);
  fireEvent.click(await screen.findByText("collect"));
  screen.getByText("1 query");
  expect((await screen.findByText("31.3 KiB")).closest("tr")!.title).toContain("7.9 KiB (stage 0.0: task 2)");
  fireEvent.click(screen.getByText("Plan"));
  await screen.findByText("== Physical Plan ==");
  fireEvent.click(screen.getByText("Copy plan"));
  expect(copyText).toHaveBeenCalledWith("== Physical Plan ==");
  fireEvent.click(screen.getByText("Job 4"));
  expect(onJobClick).toHaveBeenCalledWith(4);
});

const listed: SparkApplication = { id: "app-9", name: "listed job", attempts: [{ attemptId: "1", completed: false }] };
const lookups = () => call.mock.calls.filter(([method]) => method === "spark.application").map(([, params]) => params);
const openApp = () => document.querySelector(".detail-header .app-id")?.textContent;

function answerApps(list: () => Promise<SparkApplication[]>, lookup: () => Promise<SparkApplication | null>) {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return list();
    return method === "spark.application" ? lookup() : [];
  });
}

it("asks the server one time for a requested application that the loaded list does not have", async () => {
  const list = Promise.withResolvers<SparkApplication[]>();
  const lookup = Promise.withResolvers<SparkApplication>();
  answerApps(() => list.promise, () => lookup.promise);
  requestAppSelection("s", "app-1");
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await waitFor(() => expect(call).toHaveBeenCalled());
  expect(lookups()).toEqual([]);
  list.resolve([listed]);
  await waitFor(() => expect(lookups()).toEqual([expect.objectContaining({ baseUrl: "http://s", appId: "app-1" })]));
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  lookup.resolve(app);
  await waitFor(() => expect(openApp()).toBe("app-1"));
  expect(lookups()).toHaveLength(1);
  expect(pendingAppSelection("s")).toBeUndefined();
});

it("opens a requested application when the list fails", async () => {
  answerApps(async () => { throw "no list"; }, async () => app);
  requestAppSelection("s", "app-1");
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await waitFor(() => expect(openApp()).toBe("app-1"), { timeout: 4000 });
});

it("reports a requested application that the server does not have", async () => {
  answerApps(async () => [listed], async () => null);
  requestAppSelection("s", "app-1");
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await waitFor(() => expect(messages()).toMatchObject([{
    kind: "error", text: "Spark History has no application app-1. A new application can take some time to show.",
  }]));
  expect(pendingAppSelection("s")).toBeUndefined();
});

it("keeps the application that the user selects during the search for a requested one", async () => {
  const lookup = Promise.withResolvers<SparkApplication>();
  answerApps(async () => [listed], () => lookup.promise);
  requestAppSelection("s", "app-1");
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await waitFor(() => expect(lookups()).toHaveLength(1));
  fireEvent.click(await screen.findByText("listed job"));
  lookup.resolve(app);
  await new Promise((resolve) => setTimeout(resolve));
  expect(openApp()).toBe("app-9");
});

it("opens the stage of an insight", async () => {
  const slow = { id: 4, attemptId: 0, name: "join", status: "FAILED", failureReason: "Out of disk", numTasks: 1, numCompleteTasks: 0 };
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [listed];
    return method === "spark.stages" ? [slow] : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("listed job"));
  fireEvent.click(screen.getByText("Insights"));
  expect(await screen.findByText("Out of disk")).toBeTruthy();
  fireEvent.click(screen.getByText("Stage 4"));
  await waitFor(() => expect(document.querySelector(".subtab.active")?.textContent).toMatch(/^Stages/));
  expect([...document.querySelectorAll("tr[data-row].selected")].at(-1)?.textContent).toContain("join");
});

it("counts the stages that run now, which Spark names ACTIVE", async () => {
  const stage = (id: number, status: string) => ({ id, attemptId: 0, name: `stage ${id}`, status, numTasks: 1, numCompleteTasks: 0 });
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [app];
    return method === "spark.stages" ? [stage(1, "ACTIVE"), stage(2, "COMPLETE"), stage(3, "PENDING")] : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  await waitFor(() => expect(screen.getByLabelText("3 stages").textContent).toBe("1 / 3"));
  fireEvent.click(screen.getByText("Stages"));
  await screen.findByText("stage 1");
  expect(screen.getByLabelText("3 stages").textContent).toBe("1 / 3");
});

it("shows the garbage collection and shuffle values of an executor", async () => {
  call.mockResolvedValue([{ id: "4", address: "node:1", active: false, totalDuration: 600000, totalGCTime: 90000,
    totalInputBytes: 0, totalShuffleRead: 3072, totalShuffleWrite: 5120, removeReason: "Container killed by YARN" }]);
  render(() => <ExecutorsPane conn={() => conn} app={app} />);
  for (const text of ["1 min 30 s", "3.0 KiB", "5.0 KiB", "Container killed by YARN"]) await screen.findByText(text);
});

it("finds a query by its text and a setting by its value", async () => {
  const query = (id: number, description: string) => ({ id, status: "COMPLETED", description, duration: 5, runningJobIds: [], successJobIds: [], failedJobIds: [] });
  call.mockResolvedValue([query(1, "select a"), query(2, "insert b")]);
  render(() => <SqlPane conn={() => conn} app={app} />);
  await screen.findByText("select a");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "INSERT" } });
  expect(screen.queryByText("select a")).toBeNull();
  screen.getByText("insert b");
  cleanup();
  queryClient.clear();
  call.mockResolvedValue({ runtime: {}, sparkProperties: [["spark.master", "yarn"], ["spark.app.name", "etl"]] });
  render(() => <EnvironmentPane conn={() => conn} app={app} />);
  await screen.findByText("spark.master");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "YARN" } });
  expect(screen.queryByText("spark.app.name")).toBeNull();
  screen.getByText("spark.master");
});

it("opens the clicked attempt of a stage from the list of its job", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.stages") return [FAILED_STAGE, SECOND_ATTEMPT];
    return method === "spark.jobs" ? [{ id: 3, name: "count", status: "FAILED", stageIds: [7], numTasks: 1, numCompletedTasks: 0 }] : [];
  });
  const onStageClick = vi.fn();
  render(() => <JobsPane conn={() => conn} app={app} onStageClick={onStageClick} />);
  fireEvent.click(await screen.findByText("count"));
  fireEvent.dblClick(await screen.findByText("second scan"));
  fireEvent.contextMenu(screen.getByText("second scan"));
  menus.items.find((item) => item.label === "Open Stage")!.onClick!();
  expect(onStageClick.mock.calls).toEqual([[7, 1], [7, 1]]);
});

it("does not use a jump to a missing job in the next application", async () => {
  const other = { ...listed, id: "app-10", name: "other job" };
  call.mockImplementation(async (method: string, params: { appId?: string }) => {
    if (method === "spark.applications") return [listed, other];
    if (method === "spark.sql") {
      return [{ id: 1, status: "COMPLETED", description: "select a", duration: 5, runningJobIds: [], successJobIds: [9], failedJobIds: [] }];
    }
    if (method !== "spark.jobs" || params.appId !== "app-10") return method === "spark.sql.execution" ? null : [];
    return [{ id: 9, name: "count", status: "SUCCEEDED", stageIds: [], numTasks: 1, numCompletedTasks: 1 }];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("listed job"));
  fireEvent.click(screen.getByText("SQL"));
  fireEvent.click(await screen.findByText("select a"));
  fireEvent.click(await screen.findByText("Job 9"));
  await screen.findByText("No jobs");
  fireEvent.click(screen.getByText("other job"));
  await screen.findByText("count");
  // Only the pane of the application is open.
  expect(screen.getAllByTitle("Close details")).toHaveLength(1);
});

const appIdShown = () => document.querySelector(".detail-header .app-id")?.textContent;

it("closes the application after an edit of the URL, but not after a rename", async () => {
  call.mockImplementation(async (method: string, params: { baseUrl: string }) =>
    (method === "spark.applications" && params.baseUrl === conn.url ? [app] : []));
  const [edited, setEdited] = createSignal(conn);
  render(() => <SparkConnectionView conn={edited()} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  setEdited({ ...conn, name: "new name" });
  expect(appIdShown()).toBe("app-1");
  setEdited({ ...conn, url: "http://new" });
  expect(appIdShown()).toBeUndefined();
  await queryClient.resetQueries({ queryKey: ["s"] });
  await screen.findByText("No applications");
  expect(call.mock.calls.filter(([, params]) => params.baseUrl === "http://new" && params.appId)).toEqual([]);
});

it("keeps an application that leaves the list, and closes it only when the server does not know it", async () => {
  let list = [listed];
  const ended = { ...listed, attempts: [{ attemptId: "1", completed: true }] };
  let known: SparkApplication | null = ended;
  answerApps(async () => list, async () => known);
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("listed job"));
  expect(lookups()).toEqual([]);
  list = [];
  await queryClient.invalidateQueries({ queryKey: ["s", "spark.applications"] });
  await screen.findByText("Completed, not in the list");
  expect(appIdShown()).toBe("app-9");
  known = null;
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await waitFor(() => expect(appIdShown()).toBeUndefined());
});

it("closes only the date filter with the first Escape in the table", async () => {
  answerApps(async () => [listed], async () => null);
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("listed job"));
  fireEvent.click(screen.getByText(/^Started/));
  fireEvent.keyDown(document.querySelector("table.data")!, { key: "Escape" });
  expect(screen.queryByText("Custom range")).toBeNull();
  expect(appIdShown()).toBe("app-9");
});

it.each([
  ["keeps the list of a preset", { preset: "day", from: null, to: null }, 1],
  ["forgets the list of a custom range, which can have any time", { preset: "custom", from: 1, to: null }, 0],
])("%s an hour after the view closed", async (_what, range, kept) => {
  setSetting("started:s", range);
  onTestFinished(() => setSetting("started:s", undefined));
  const started = { ...listed, attempts: [{ attemptId: "1", completed: true, startTime: Date.now() }] };
  answerApps(async () => [started], async () => null);
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  await screen.findByText("listed job");
  vi.useFakeTimers();
  cleanup();
  vi.advanceTimersByTime(3_600_000);
  expect(queryClient.getQueriesData({ queryKey: ["s", "spark.applications"] })).toHaveLength(kept);
});

it("ignores a late search answer of the old server after an edit of the URL", async () => {
  const search = Promise.withResolvers<SparkApplication>();
  call.mockImplementation((method: string) => (method === "spark.application" ? search.promise : Promise.resolve([])));
  const [edited, setEdited] = createSignal(conn);
  requestAppSelection("s", "app-1");
  render(() => <SparkConnectionView conn={edited()} tabKey="t" />);
  await waitFor(() => expect(call.mock.calls.map(([method]) => method)).toContain("spark.application"));
  setEdited({ ...conn, url: "http://new" });
  search.resolve(app);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(appIdShown()).toBeUndefined();
});

it.each(["error", "loading"])("does not show the graph of a job for the next one: %s", async (mode) => {
  call.mockImplementation(async (method: string, p: { jobId?: string }) => {
    if (method === "spark.jobs") return [1, 2].map((id) => ({ id, name: `job-${id}`, status: "SUCCEEDED", stageIds: [id], numTasks: 1, numCompletedTasks: 1 }));
    if (method !== "spark.dag.job") return [];
    if (p.jobId === "2") { if (mode === "error") throw new Error("HTTP 500"); return new Promise(() => {}); }
    return { stages: [{ dot: "digraph G { subgraph graph_stage_1 { } }" }], edges: [] };
  });
  const { container } = render(() => <JobsPane conn={() => conn as never} app={app} />);
  fireEvent.click(await screen.findByText("job-1"));
  fireEvent.click(await screen.findByText("DAG"));
  await waitFor(() => expect(container.querySelector("svg title")?.textContent).toBe("cluster_stage_1"));
  fireEvent.click(screen.getByText("job-2"));
  if (mode === "error") await waitFor(() => expect(container.querySelector(".error-banner")).toBeTruthy(), { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 200));
  expect(container.querySelector("g.cluster title")).toBeNull();
}, 10000);

it.each([["Jobs", JobsPane], ["Stages", StagesPane], ["Queries", SqlPane]])("%s: a list that did not load gives no number", async (title, Pane) => {
  call.mockRejectedValue("HTTP 500");
  const { container } = render(() => <Pane conn={() => conn} app={app} />);
  await screen.findByText("HTTP 500", undefined, { timeout: 5000 });
  expect(container.querySelector(".pane-title")!.textContent).toBe(title);
});

it("reads the graph of a job only when its tab is open", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.jobs") return [{ id: 1, name: "job-1", status: "SUCCEEDED", stageIds: [1], numTasks: 1, numCompletedTasks: 1 }];
    return method === "spark.dag.job" ? { stages: [], edges: [] } : [];
  });
  const graphReads = () => call.mock.calls.filter(([method]) => method === "spark.dag.job").length;
  render(() => <JobsPane conn={() => conn} app={app} />);
  fireEvent.click(await screen.findByText("job-1"));
  await screen.findByText("No stages");
  expect(graphReads()).toBe(0);
  fireEvent.click(screen.getByText("DAG"));
  await waitFor(() => expect(graphReads()).toBe(1));
});

it("opens the failed attempt of a stage from its insight", async () => {
  const stage = { id: 5, name: "scan", numTasks: 4, numFailedTasks: 0, executorRunTime: 0, shuffleReadBytes: 0 };
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [app];
    return method === "spark.stages" ? [
      { ...stage, attemptId: 1, status: "COMPLETE", numCompleteTasks: 4 },
      { ...stage, attemptId: 0, status: "FAILED", numCompleteTasks: 1, failureReason: "FetchFailed" },
    ] : [];
  });
  const { container } = render(() => <SparkConnectionView conn={conn} tabKey="conn:s" />);
  fireEvent.click(await screen.findByText("app-1"));
  fireEvent.click(await screen.findByText("Insights"));
  fireEvent.click(await screen.findByText("Stage 5, attempt 0"));
  await waitFor(() => expect(container.querySelector('tr[data-row="5:0"]')?.classList).toContain("selected"));
});

it("shows an active stage as running", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.stages"
    ? [{ id: 7, attemptId: 0, name: "scan", status: "ACTIVE", numTasks: 4, numCompleteTasks: 1 }] : []));
  render(() => <StagesPane conn={() => conn} app={app} />);
  const status = await screen.findByText("Active");
  expect(status.querySelector(".status-icon.running")).not.toBeNull();
});

it("does not show a dead executor as an error, because dynamic allocation removes idle executors", async () => {
  call.mockResolvedValue([{ id: "1", active: true }, { id: "2", active: false }]);
  const { container } = render(() => <ExecutorsPane conn={() => conn} app={app} />);
  const dead = await screen.findByText("Dead", { selector: "td .status-cell" });
  expect(dead.querySelector(".status-icon.neutral")).not.toBeNull();
  expect(container.querySelector(".status-icon.error")).toBeNull();
});

it("adds the current values of the active executors, and the failed tasks of all executors", async () => {
  const executor = { active: true, totalCores: 4, activeTasks: 3, failedTasks: 1, memoryUsed: 1024 ** 3, maxMemory: 4 * 1024 ** 3 };
  call.mockResolvedValue([{ ...executor, id: "1" }, { ...executor, id: "2" }, { ...executor, id: "3", active: false }]);
  const { container } = render(() => <ExecutorsPane conn={() => conn} app={app} />);
  await screen.findByText("Dead", { selector: "td .status-cell" });
  const metrics = [...container.querySelectorAll(".metric")]
    .map((m) => `${m.querySelector(".label")!.textContent}: ${m.querySelector(".value")!.textContent}`);
  expect(metrics).toEqual([
    "Active: 2", "Dead: 1", "Cores: 8", "Storage memory: 2.0 / 8.0 GiB", "Tasks running: 6", "Failed tasks: 3",
  ]);
  expect(container.querySelector(".metric [role=meter]")!.getAttribute("aria-valuenow")).toBe(String(2 * 1024 ** 3));
  expect(screen.getByText("3", { selector: ".value:has(.error)" })).toBeTruthy();
});

it("tells that the filter has no match, and that the limit can hide applications", async () => {
  const apps = Array.from({ length: 50 }, (_, i) => ({ ...app, id: `app-${i}`, name: `job ${i}` }));
  localStorage.clear();
  call.mockImplementation(async (method: string) => (method === "spark.applications" ? apps : []));
  render(() => <SparkConnectionView conn={{ ...conn, id: "limited" }} tabKey="t" />);
  await screen.findByText("job 1");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "nothing" } });
  expect(screen.getByText("No application matches the filter")).toBeTruthy();
  fireEvent.click(screen.getByText(/^Limit: 100/));
  fireEvent.click(screen.getByText("50"));
  await screen.findByText("No application matches the filter. The list has only 50 applications, so a higher limit can show more.");
});

it("filters all sections of the environment and hides the sections without a match", async () => {
  let answer!: (value: unknown) => void;
  call.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { container } = render(() => <EnvironmentPane conn={() => conn} app={app} />);
  expect(screen.getByText("Loading…")).toBeTruthy();
  answer({ runtime: { javaVersion: "17", javaHome: "/jdk", scalaVersion: "2.12" }, sparkProperties: [["spark.app.name", "java job"], ["spark.master", "yarn"]] });
  await screen.findByText("spark.master");
  const sections = () => [...container.querySelectorAll(".head")].map((head) => head.textContent!.trim());
  expect(sections()).toEqual(["Runtime 3", "Spark properties 2"]);
  const filter = (value: string) => fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value } });
  filter(" java ");
  expect(sections()).toEqual(["Runtime 2", "Spark properties 1"]);
  filter("master");
  expect(sections()).toEqual(["Spark properties 1"]);
  filter("nothing");
  expect(screen.getByText("No property matches the filter")).toBeTruthy();
});

it("shows only the different settings of two applications, with the runs of the same program first", async () => {
  const environments: Record<string, [string, string][]> = {
    "app-1": [["spark.executor.memory", "8g"], ["spark.master", "yarn"], ["spark.only.here", "1"]],
    "app-3": [["spark.executor.memory", "4g"], ["spark.master", "yarn"], ["spark.only.there", "2"]],
  };
  call.mockImplementation(async (method: string, params: { appId: string }) =>
    (method === "spark.environment" ? { runtime: { javaVersion: "17" }, sparkProperties: environments[params.appId] } : []));
  const other = (id: string, name: string): SparkApplication => ({ id, name, attempts: [{ completed: true }] });
  const { container } = render(() =>
    <EnvironmentPane conn={() => conn} app={app} applications={[other("app-2", "report"), app, other("app-3", "job")]} />);
  await screen.findByText("spark.master");
  const select = screen.getByLabelText<HTMLSelectElement>("Compare with");
  expect([...select.options].map((option) => option.value)).toEqual(["", "app-3", "app-2"]);

  fireEvent.change(select, { target: { value: "app-3" } });
  await screen.findByText("4g");
  const rows = [...container.querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent));
  expect(rows).toEqual([["spark.executor.memory", "8g", "4g"], ["spark.only.here", "1", "—"], ["spark.only.there", "—", "2"]]);

  fireEvent.change(select, { target: { value: "" } });
  expect(await screen.findByText("spark.master")).toBeTruthy();
});

it("keeps the compared application in its list after a refresh", async () => {
  call.mockImplementation(async () => ({ runtime: { javaVersion: "17" }, sparkProperties: [] }));
  const load = (): SparkApplication[] => [{ id: "app-2", name: "report", attempts: [{ completed: true }] }];
  const [applications, setApplications] = createSignal(load());
  render(() => <EnvironmentPane conn={() => conn} app={app} applications={applications()} />);
  const select = screen.getByLabelText<HTMLSelectElement>("Compare with");
  fireEvent.change(select, { target: { value: "app-2" } });
  setApplications(load());
  expect(select.value).toBe("app-2");
});

const LOG_TEXT = { start: 0, end: 3, total: 3, text: "abc" };
const withLog = (id: string) => ({ id, address: `node-${id}`, active: true, executorLogs: { stdout: "x", stderr: "x" } });

it("shows the log of a driver that has one", async () => {
  call.mockImplementation(async (method: string) => (method === "spark.executors" ? [withLog("driver")] : LOG_TEXT));
  render(() => <ConsolePane conn={() => conn} app={app} />);
  expect(await screen.findByText("abc")).toBeTruthy();
});

const loggedExecutors = () => call.mock.calls.filter(([method]) => method === "spark.logs").map(([, params]) => params.executorId);

it("opens the log of an executor, and keeps this executor when the tab changes", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [app];
    if (method === "spark.executors") return [withLog("driver"), withLog("4"), { ...withLog("5"), executorLogs: {} }];
    return method === "spark.logs" ? LOG_TEXT : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  fireEvent.click(screen.getByRole("tab", { name: /Executors/ }));
  fireEvent.contextMenu(await screen.findByText("node-5"));
  expect(menus.items.find((item) => item.label === "Open Log")!.disabled).toBe(true);
  fireEvent.contextMenu(screen.getByText("node-4"));
  menus.items.find((item) => item.label === "Open Log")!.onClick!();
  await waitFor(() => expect(loggedExecutors()).toEqual(["4"]));
  fireEvent.click(screen.getByRole("tab", { name: "Info" }));
  fireEvent.click(screen.getByRole("tab", { name: "Console" }));
  await waitFor(() => expect(loggedExecutors()).toEqual(["4", "4"]));
});

it("opens the log of the executor that ran a task", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [app];
    if (method === "spark.stages") return [FAILED_STAGE];
    if (method === "spark.executors") return [withLog("driver"), withLog("4")];
    if (method === "spark.stage.tasks") return [{ id: 1, index: 0, attempt: 0, status: "FAILED", duration: 5, executorId: "4", host: "node-of-task" }];
    return method === "spark.logs" ? LOG_TEXT : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  fireEvent.click(screen.getByRole("tab", { name: /Stages/ }));
  fireEvent.click(await screen.findByText("scan"));
  fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
  fireEvent.contextMenu(await screen.findByText("node-of-task"));
  menus.items.find((item) => item.label === "Open Executor Log")!.onClick!();
  await waitFor(() => expect(loggedExecutors()).toEqual(["4"]));
});

it("opens the log of a lost executor from its insight", async () => {
  const lost = { active: false, removeReason: "Container killed by YARN for exceeding memory limits." };
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [app];
    if (method === "spark.executors") return [withLog("driver"), { ...withLog("4"), ...lost }];
    return method === "spark.logs" ? LOG_TEXT : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  fireEvent.click(screen.getByText("Insights"));
  fireEvent.click(await screen.findByText("Open log"));
  await waitFor(() => expect(loggedExecutors()).toEqual(["4"]));
});

it("loads the details again when an application that ran at the last look is complete, and then only one time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const names = ["first", "last"];
  call.mockImplementation(async (method: string) => (method === "spark.jobs"
    ? names.map((name, id) => ({ id, name, status: "SUCCEEDED", stageIds: [], numTasks: 1, numCompletedTasks: 1 })).slice(0, isComplete ? 2 : 1) : []));
  let isComplete = false;
  const show = (completed: boolean) => render(() =>
    <JobsPane conn={() => conn} app={{ ...app, attempts: [{ attemptId: "2", completed }] }} />);
  const running = show(false);
  await screen.findByText("first");
  running.unmount();

  isComplete = true;
  vi.setSystemTime(Date.now() + 60_000);
  const complete = show(true);
  await screen.findByText("last");
  complete.unmount();

  call.mockClear();
  vi.setSystemTime(Date.now() + 60_000);
  show(true);
  await screen.findByText("last");
  expect(call).not.toHaveBeenCalled();
});

it("counts the items again for the closed tabs when the application completes", async () => {
  let completed = false;
  call.mockImplementation(async (method: string) => {
    if (method === "spark.applications") return [{ ...app, attempts: [{ attemptId: "2", completed }] }];
    return method === "spark.stages"
      ? [{ id: 1, attemptId: 0, name: "scan", status: completed ? "COMPLETE" : "ACTIVE", numTasks: 1, numCompleteTasks: 0 }] : [];
  });
  render(() => <SparkConnectionView conn={conn} tabKey="t" />);
  fireEvent.click(await screen.findByText("job"));
  await waitFor(() => expect(screen.getByLabelText("1 stage").textContent).toBe("1 / 1"));
  completed = true;
  await queryClient.invalidateQueries({ queryKey: ["s"] });
  await waitFor(() => expect(screen.getByLabelText("1 stage").textContent).toBe("1"));
});

it("asks for the applications of the chosen state, and keeps at least one state", async () => {
  call.mockResolvedValue([]);
  render(() => <SparkConnectionView conn={{ ...conn, id: "states" }} tabKey="conn:states" />);
  const requestedState = () => call.mock.calls.findLast(([method]) => method === "spark.applications")?.[1].status;
  const toggle = async (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: "State" }));
    fireEvent.click(await screen.findByText(label));
  };
  await waitFor(() => expect(call).toHaveBeenCalled());
  expect(requestedState()).toBeUndefined();
  await toggle("Completed");
  await waitFor(() => expect(requestedState()).toBe("running"));
  await toggle("Running");
  expect(setting("states:states", [])).toEqual(["RUNNING"]);
});
