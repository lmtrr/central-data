import type { Col } from "../../components/DataTable";
import { LABELS } from "../../spark/labels";
import { elapsed } from "../../format";
import type { StageData } from "../../spark/types";

// An active stage runs now. In other services, ACTIVE means healthy.
const stageTone = (stage: StageData) => (stage.status === "ACTIVE" ? "running" : undefined);

// The logs of Spark use the same form, for example "stage 7.1" for the first retry.
export const stageNumber = ({ id, attemptId }: StageData) => (attemptId ? `${id}.${attemptId}` : id);

export const STAGE_COLUMNS: Col<StageData>[] = [
  { id: "id", header: LABELS.stage.id, kind: "number", accessor: stageNumber, width: 80 },
  { id: "status", header: LABELS.stage.status, kind: "status", accessor: (s) => s.status, tone: stageTone, width: 100 },
  { id: "name", header: LABELS.stage.name, accessor: (s) => s.name, width: 250, flexible: true },
  {
    id: "duration", header: LABELS.stage.duration, kind: "duration", width: 100,
    accessor: (s) => elapsed(s.firstTaskLaunchedTime, s.completionTime, s.status === "ACTIVE"),
  },
  {
    id: "tasks", header: LABELS.stage.tasks, kind: "progress",
    accessor: (s) => s.numCompleteTasks, progressTotal: (s) => s.numTasks, width: 140,
  },
  { id: "input", header: LABELS.stage.input, kind: "bytes", accessor: (s) => s.inputBytes, width: 100 },
  { id: "output", header: LABELS.stage.output, kind: "bytes", accessor: (s) => s.outputBytes, width: 100 },
  { id: "shuffleRead", header: LABELS.stage.shuffleRead, kind: "bytes", accessor: (s) => s.shuffleReadBytes, width: 120 },
  { id: "shuffleWrite", header: LABELS.stage.shuffleWrite, kind: "bytes", accessor: (s) => s.shuffleWriteBytes, width: 120 },
];

export const stageKey = (stage: StageData) => `${stage.id}:${stage.attemptId}`;
