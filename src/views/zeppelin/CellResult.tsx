import { onCleanup, Show, untrack } from "solid-js";
import { reportInfo } from "../../status";
import { withOutputHeight } from "../../zeppelin/cellConfig";
import { isExecuting } from "../../zeppelin/runState";
import { withSavedChart } from "../../zeppelin/savedChart";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import ResultView from "./ResultView";
import type { CellPartProps } from "./cellParts";

// Polling reports the end of a run before the app reads its output and finish time.
function awaitsOutput(p: ZeppelinParagraph): boolean {
  return isExecuting(p.status) || (!p.results && !p.dateFinished);
}

/** The output of the last run. During a new run, an empty place of the same height stays, so the page does not move. */
export default function CellResult(props: CellPartProps) {
  const { places, configs, visibility, notebook, reveal, editCode } = props.parts;
  let resultHeight = 0;
  const pid = () => props.cell.id;
  const isHidden = () => visibility.isHidden(props.cell, "result");
  return (
    <Show when={!isHidden() && (props.cell.results?.msg?.length ?? 0) > 0} fallback={
      <Show when={!isHidden() && awaitsOutput(props.cell) && resultHeight}>
        <div class="result-pending" style={{ "min-height": `${resultHeight}px` }}
          ref={() => onCleanup(() => { resultHeight = 0; })} />
      </Show>
    }>
      {/* The cleanup runs before the old output leaves the page, so its height is still correct. */}
      <div onDblClick={() => { if (visibility.isHidden(props.cell, "code")) void editCode(pid()); }} ref={el => onCleanup(() => {
        resultHeight = untrack(() => isExecuting(props.cell.status)) ? el.offsetHeight : 0;
      })}>
        <ResultView results={props.cell.results} noteKey={notebook.tabKey} paragraphId={pid()}
          config={props.cell.config}
          setHeight={(index, height, type) => configs.change([pid()], config => withOutputHeight(config, index, height, type))}
          setChart={(index, chart) => configs.change([pid()], config => withSavedChart(config, index, chart), true)}
          source={props.cell.text ?? ""} select={async (from, to, source) => {
            reveal(pid());
            if (!await places.handles.get(pid())?.select(from, to, source)) reportInfo("The code changed. Run the cell again.");
          }} />
      </div>
    </Show>
  );
}
