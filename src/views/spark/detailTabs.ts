import { createSignal } from "solid-js";

export const DETAIL_TABS = ["Console", "Info", "Insights", "Jobs", "Stages", "Executors", "Environment", "Storage", "SQL"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];

/** The open tab of an application, and the item that a link in a different tab opens there. */
export function createDetailTabs() {
  const [tab, setTab] = createSignal<DetailTab>("Info");
  const [stage, setStage] = createSignal<number | null>(null);
  const [stageAttempt, setStageAttempt] = createSignal<number>();
  const [job, setJob] = createSignal<number | null>(null);
  const logExecutor = createSignal<string | null>(null);
  const [, setLogExecutor] = logExecutor;

  function openStage(stageId: number, attemptId?: number) {
    setTab("Stages");
    setStageAttempt(attemptId);
    setStage(stageId);
  }

  function openJob(jobId: number) {
    setTab("Jobs");
    setJob(jobId);
  }

  function openLog(executorId: string) {
    setLogExecutor(executorId);
    setTab("Console");
  }

  function forgetItems() {
    setStage(null);
    setJob(null);
    setLogExecutor(null);
  }

  return { tab, setTab, stage, setStage, stageAttempt, job, setJob, logExecutor, openStage, openJob, openLog, forgetItems };
}

export type DetailTabs = ReturnType<typeof createDetailTabs>;
