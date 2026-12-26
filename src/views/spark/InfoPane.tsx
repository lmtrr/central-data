import { createMemo } from "solid-js";
import DetailGrid, { type Detail } from "../../components/DetailGrid";
import { attemptDuration, formatDuration, formatTime, latestAttempt } from "../../format";
import type { PaneProps } from "./common";

export default function InfoPane(props: PaneProps) {
  const attempt = () => latestAttempt(props.app);
  const rows = createMemo(() => {
    const a = attempt();
    if (!a) return [];
    const entries: Detail[] = [
      ["App ID", props.app.id],
      ["Name", props.app.name],
      ["Attempt ID", a.attemptId || "—"],
      ["Spark user", a.sparkUser ?? "—"],
      ["Spark version", a.appSparkVersion ?? "—"],
      ["Start time", formatTime(a.startTime)],
      ["End time", formatTime(a.endTime)],
      ["Last updated", formatTime(a.lastUpdated)],
      ["Duration", formatDuration(attemptDuration(a))],
      ["Completed", a.completed ? "Yes" : "No"],
    ];
    return entries;
  });
  return <DetailGrid rows={rows()} />;
}
