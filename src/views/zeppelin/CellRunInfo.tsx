import { resolveInterpreter } from "../../zeppelin/interpreters";
import { serverKey } from "../../zeppelin/serverClock";
import { RunInfo } from "./CellStatus";
import type { CellPartProps } from "./cellParts";

/** The state of the last run, with the interpreter of the cell. */
export default function CellRunInfo(props: CellPartProps) {
  const { conn, runs, runTimes, interpreters, interpreterMenu, places } = props.parts;
  const pid = () => props.cell.id;
  const chooseInterpreter = (button: HTMLElement) => {
    places.setSelected(pid());
    void interpreterMenu.open(pid(), button);
  };
  return (
    <RunInfo cell={props.cell} server={serverKey(conn())} elapsed={runTimes.elapsed(pid())}
      interpreter={resolveInterpreter(props.cell.text ?? "", interpreters.defaultGroup(), interpreters.groups())}
      busy={interpreterMenu.loading() === pid() && !interpreters.groups()} locked={runs.isLocked(props.cell)}
      chooseInterpreter={chooseInterpreter} />
  );
}
