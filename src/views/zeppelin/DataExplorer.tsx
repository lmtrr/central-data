import { createMemo, createSignal, Show } from "solid-js";
import { catalogResults } from "../../zeppelin/catalog";
import { interpreterResolver, type InterpreterResolver, type ResultInterpreter } from "../../zeppelin/interpreters";
import type { ZeppelinNote } from "../../zeppelin/types";
import type { SparkWorkspace } from "../../zeppelin/workspace";
import FrameInspector from "./FrameInspector";
import PanelHeader from "../../components/PanelHeader";
import Segmented from "../../components/Segmented";
import CompareSchemas from "./explorer/CompareSchemas";
import QueryHistory from "./explorer/QueryHistory";
import Plans from "./explorer/Plans";
import WorkspaceTables from "./explorer/WorkspaceTables";
import Catalog, { createCatalogChoices } from "./explorer/Catalog";

interface Props {
  server?: string;
  note: ZeppelinNote;
  workspace?: SparkWorkspace;
  resolve?: InterpreterResolver;
  busy: boolean;
  run: (text: string) => void;
  close: () => void;
}

const NOTE_TABS = ["Catalog", "DataFrame"] as const;
const WORKSPACE_TABS = ["Catalog", "Workspace", "Compare", "Queries", "Plans", "DataFrame"] as const;
type ExplorerTab = (typeof WORKSPACE_TABS)[number];

export default function DataExplorer(props: Props) {
  const [tab, setTab] = createSignal<ExplorerTab>("Catalog");
  const catalogChoices = createCatalogChoices();
  const finished = createMemo(() => props.note.paragraphs.filter(p => p.status === "FINISHED"), [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p.text === b[i].text && p.results === b[i].results),
  });
  const defaultGroup = createMemo(() => props.note.defaultInterpreterGroup);
  const resolve = createMemo(() => props.resolve ?? interpreterResolver(defaultGroup(), null));
  const interpreter: ResultInterpreter = cell => props.workspace?.interpreter(cell) ?? resolve()(cell.text);
  const result = createMemo(() => catalogResults(props.workspace?.verified() ?? finished(), interpreter));
  return (
    <section class="note-nav data-explorer" aria-label="Data explorer">
      <PanelHeader title="Data explorer" close={props.close}>
        <Segmented label="Source" choices={props.workspace ? WORKSPACE_TABS : NOTE_TABS} value={tab()} onPick={setTab} />
        <span class="panel-note">Queries add and run a new Spark cell.</span>
      </PanelHeader>
      <Show when={tab() === "Compare" && props.workspace}>{workspace => <CompareSchemas workspace={workspace()} />}</Show>
      <Show when={tab() === "Queries" && props.workspace}>{workspace => <QueryHistory workspace={workspace()} server={props.server} />}</Show>
      <Show when={tab() === "Plans" && props.workspace}>{workspace => <Plans workspace={workspace()} note={props.note} />}</Show>
      <Show when={tab() === "Workspace" && props.workspace}>{workspace =>
        <WorkspaceTables workspace={workspace()} busy={props.busy} run={props.run} />
      }</Show>
      <Show when={tab() === "DataFrame"}>
        <FrameInspector cells={finished()} interpreter={interpreter} busy={props.busy} run={props.run} />
      </Show>
      <Show when={tab() === "Catalog"}>
        <Catalog choices={catalogChoices} result={result()} busy={props.busy} run={props.run} />
      </Show>
    </section>
  );
}
