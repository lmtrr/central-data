import { lazy, Show } from "solid-js";
import { cellTitle } from "../../zeppelin/directive";
import { serverKey } from "../../zeppelin/serverClock";
import type { CellParts } from "./NotebookCell";
import type { NotePanels } from "./notePanels";

const SparkActivity = lazy(() => import("./SparkActivity"));
const DataExplorer = lazy(() => import("./DataExplorer"));
const TemplatePanel = lazy(() => import("./TemplatePanel"));
const RunHistory = lazy(() => import("./RunHistory"));

/** The open panels above the cells. */
export default function NotePanelList(props: { parts: CellParts; panels: NotePanels; isVisible: boolean }) {
  // Both objects stay the same as long as the note is open.
  const { notebook: { note, noteId, ids, cell }, conn, places, runs, runTimes, structure, intelligence, interpreters } = props.parts;
  const { templates, runHistory, explorer, activity } = props.panels;

  function titleOf(pid: string): string {
    const named = cell(pid);
    return named ? cellTitle(named) : "";
  }

  return (
    <>
      <Show when={templates.isOpen()}><TemplatePanel close={templates.close} /></Show>
      <Show when={runHistory.isOpen()}>
        <RunHistory server={serverKey(conn())} runs={runTimes.runs()} ids={ids()} label={titleOf} select={places.select}
          close={runHistory.close} keep={runTimes.keep()} toggle={runTimes.toggleKeep} />
      </Show>
      <Show when={explorer.isOpen() && note()}>
        {current => (
          <DataExplorer server={serverKey(conn())} note={current()} workspace={intelligence.workspace} resolve={interpreters.resolver()}
            busy={structure.inspecting() || runs.running() || !!runs.queue()} run={structure.inspect} close={explorer.close} />
        )}
      </Show>
      <Show when={activity.isOpen()}>
        <SparkActivity active={props.isVisible} noteId={noteId} ids={ids()} select={places.select} close={activity.close} />
      </Show>
    </>
  );
}
