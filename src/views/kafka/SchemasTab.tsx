import { createMemo, createSignal, For, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import { copyOrReport } from "../../clipboard";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import PaneHeader from "../../components/PaneHeader";
import SplitPane from "../../components/SplitPane";
import type { Connection } from "../../connections/types";
import { sortByName } from "../../sortOrder";
import { sparkQuery } from "../spark/query";
import { prettyJson } from "./json";
import { registryParams } from "./params";
import type { KafkaSchema } from "./types";

const SUBJECT_COLUMNS: Col<string>[] = [{ id: "subject", header: "Subject", accessor: (s) => s, width: 300 }];

export default function SchemasTab(props: { conn: () => Connection; selected: string | null; onSelect: (subject: string) => void }) {
  const [filter, setFilter] = createSignal("");
  const subjects = sparkQuery<string[]>(props.conn, "kafka.subjects", () => registryParams(props.conn()));
  const rows = createMemo(() => sortByName(subjects.data() ?? [], String));

  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter subjects" value={filter()} onChange={setFilter} />
      </div>
      <SplitPane
        direction="horizontal"
        persistKey={`kafka-schemas:${props.conn().id}`}
        defaultRatio={0.4}
        first={
          <DataTable
            tableKey={`kafka-schemas:${props.conn().id}`}
            data={rows()}
            columns={SUBJECT_COLUMNS}
            rowKey={(s) => s}
            loading={subjects.loading()}
            error={subjects.error()}
            onRetry={subjects.reload}
            emptyText="The registry has no schemas"
            filter={filter()}
            selectedKey={props.selected}
            onSelect={props.onSelect}
          />
        }
        second={
          <Show when={props.selected} keyed fallback={<div class="nothing">Select a subject to see its schema</div>}>
            {(subject) => <SchemaDetail conn={props.conn} subject={subject} />}
          </Show>
        }
      />
    </>
  );
}

function SchemaDetail(props: { conn: () => Connection; subject: string }) {
  const [version, setVersion] = createSignal<number | null>(null);
  const detail = sparkQuery<KafkaSchema>(props.conn, "kafka.schema", () => ({
    ...registryParams(props.conn()), subject: props.subject, ...(version() === null ? {} : { version: version() }),
  }));
  return (
    <div class="pane">
      <div class="detail-header"><span class="app-name">{props.subject}</span></div>
      <Show when={detail.error()}>
        {(error) => <div class="nothing">{error()}<button onClick={detail.reload}>Retry</button></div>}
      </Show>
      <Show when={detail.data()} fallback={<Show when={detail.loading()}><div class="nothing">Loading…</div></Show>}>
        {(schema) => (
          <>
            <PaneHeader right={<button onClick={() => copyOrReport(schema().schema)}><Copy size={13} /> Copy schema</button>}>
              <select aria-label="Version" value={String(schema().version)} onChange={(e) => setVersion(Number(e.currentTarget.value))}>
                <For each={schema().versions}>{(v) => <option value={String(v)}>Version {v}</option>}</For>
              </select>
              <span class="pane-title">{schema().type}, ID {schema().id}</span>
            </PaneHeader>
            <Show when={schema().references.length > 0}>
              <div class="console-note">Uses {schema().references.join("; ")}</div>
            </Show>
            <div class="console-text wrap"><div class="log-line">{prettyJson(schema().schema) ?? schema().schema}</div></div>
          </>
        )}
      </Show>
    </div>
  );
}
