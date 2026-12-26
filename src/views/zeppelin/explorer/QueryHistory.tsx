import { createMemo, createSignal, For } from "solid-js";
import { copyOrReport } from "../../../clipboard";
import { formatDuration } from "../../../format";
import type { SparkWorkspace } from "../../../zeppelin/workspace";
import FilterInput from "../../../components/FilterInput";
import ServerTime from "../ServerTime";

export default function QueryHistory(props: { workspace: SparkWorkspace; server?: string }) {
  const [filter, setFilter] = createSignal("");
  const changes = createMemo(() => {
    const last = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const query of [...props.workspace.queries()].reverse()) {
      if (query.duration == null) continue;
      const previous = last.get(query.sql);
      const delta = previous ? Math.round((query.duration / previous - 1) * 100) : undefined;
      labels.set(query.id, formatDuration(query.duration) + (delta == null ? "" : ` (${delta > 0 ? "+" : ""}${delta}% vs previous identical SQL)`));
      last.set(query.sql, query.duration);
    }
    return labels;
  });
  const matches = createMemo(() => props.workspace.queries().filter(q => q.sql.toLowerCase().includes(filter().toLowerCase())));
  return <>
    <div class="note-nav-controls">
      <FilterInput placeholder="Find SQL" label="Filter query history" value={filter()} onChange={setFilter} />
      Successful Spark SQL runs in this tab
    </div>
    <div class="workspace-tree">
      <For each={matches()} fallback="No matching runs.">{q =>
        <details>
          <summary>
            <ServerTime class="query-time" server={props.server} clock={q.finished} />
            <span class="query-duration">{changes().get(q.id)}</span>
            <span class="query-sql">{q.sql.trim().slice(0, 80)}</span>
          </summary>
          <pre>{q.sql}</pre>
          <button onClick={() => copyOrReport(q.sql)}>Copy SQL</button>
        </details>
      }</For>
    </div>
  </>;
}
