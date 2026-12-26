import { createMemo, For, Index, Match, Show, Switch } from "solid-js";
import { openLink } from "../../links";
import { state } from "../../store";
import { failureDetails, failureLine, historyLinks } from "../../zeppelin/failure";
import { outputHeight } from "../../zeppelin/cellConfig";
import type { ChosenChart } from "../../zeppelin/savedChart";
import type { ZeppelinMsg, ZeppelinParagraphConfig, ZeppelinResults } from "../../zeppelin/types";
import HtmlOutput from "./result/HtmlOutput";
import OutputBox from "./result/OutputBox";
import TableOutput from "./result/TableOutput";
import TextOutput from "./result/TextOutput";

const RESIZABLE_TYPES = ["TEXT", "TABLE", "HTML"];

interface Props {
  results: ZeppelinResults | null | undefined;
  source?: string;
  select?: (from: number, to: number, source: string) => void;
  noteKey: string;
  paragraphId: string;
  config?: ZeppelinParagraphConfig | null;
  setHeight?: (index: number, height: number, type: ZeppelinMsg["type"]) => void;
  setChart?: (index: number, chart: ChosenChart) => void;
}

const typeOf = (output: ZeppelinMsg) => output.type ?? "TEXT";

/** The cause of a failure, with links to the line in the cell and to the application. */
function Failure(props: Pick<Props, "results" | "source" | "select">) {
  const failure = createMemo(() => failureDetails(props.results));
  const line = createMemo(() => failureLine(props.results, props.source ?? ""));
  const servers = createMemo(() => state.connections.filter((c) => c.type === "spark-history" && c.enabled !== false && c.url));
  return (
    <Show when={failure()}>
      {(details) => (
        <aside class="note-failure">
          <strong>Cause</strong> {details().cause}
          <Show when={details().check}>{(check) => <div>{check()}</div>}</Show>
          <Show when={props.select && line()}>
            {(hit) => <button onClick={() => props.select?.(hit().from, hit().to, props.source!)}>Go to line {hit().number}</button>}
          </Show>
          <Show when={details().application}>
            <For each={servers()}>
              {(server) => (
                <div>{server.name}
                  <For each={historyLinks(server.url!, details())}>
                    {(link) => <button title={link.url} onClick={() => void openLink(link.url)}>{link.label}</button>}
                  </For>
                </div>
              )}
            </For>
          </Show>
        </aside>
      )}
    </Show>
  );
}

export default function ResultView(props: Props) {
  const hasFailed = () => props.results?.code === "ERROR";
  const outputs = () => props.results?.msg ?? [];
  const shownOutputs = createMemo(() => (failureDetails(props.results)?.isWholeOutput ? [] : outputs()));

  // The view of an output stays when a running cell sends more data, so the choices of the user in it also stay.
  const Output = (item: { output: ZeppelinMsg; index: number; isAtEnd: () => boolean }) => (
    <Switch fallback={<pre class="result-text">{item.output.data}</pre>}>
      <Match when={typeOf(item.output) === "TEXT"}><TextOutput data={item.output.data ?? ""} isAtEnd={item.isAtEnd} /></Match>
      <Match when={typeOf(item.output) === "TABLE"}>
        <TableOutput data={item.output.data ?? ""} tableKey={`${props.noteKey}:${props.paragraphId}:${item.index}`}
          config={props.config} outputIndex={item.index} setChart={props.setChart} />
      </Match>
      <Match when={typeOf(item.output) === "HTML"}><HtmlOutput data={item.output.data ?? ""} /></Match>
      <Match when={typeOf(item.output) === "IMG"}>
        <img class="result-img" src={`data:image/png;base64,${item.output.data ?? ""}`} alt="" />
      </Match>
    </Switch>
  );

  return (
    <div class={`paragraph-result ${hasFailed() ? "error" : ""}`}>
      <Failure results={props.results} source={props.source} select={props.select} />
      <Index each={shownOutputs()}>
        {(output, i) => (
          <OutputBox
            label={`Height of output ${i + 1}`}
            output={output()}
            resizable={!!props.setHeight && RESIZABLE_TYPES.includes(typeOf(output()))}
            height={outputHeight(props.config, i, output().type)}
            setHeight={(height) => props.setHeight?.(i, height, output().type)}
          >
            {(isAtEnd) => <Output output={output()} index={i} isAtEnd={isAtEnd} />}
          </OutputBox>
        )}
      </Index>
      <Show when={hasFailed() && outputs().length === 0}>
        <pre class="result-text error">Execution failed</pre>
      </Show>
    </div>
  );
}
