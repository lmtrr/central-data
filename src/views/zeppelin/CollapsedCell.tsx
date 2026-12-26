import type { JSX } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { cellTitle } from "../../zeppelin/directive";
import { StateIcon } from "./CellStatus";
import type { CellPartProps } from "./cellParts";
import CellRunInfo from "./CellRunInfo";

/** The one line that a collapsed cell shows. */
export default function CollapsedCell(props: CellPartProps & { class: string; openMenu: (e: MouseEvent) => void; widthHandle: JSX.Element }) {
  const { places, visibility } = props.parts;
  const expand = () => {
    places.setSelected(props.cell.id);
    visibility.setCollapsed(props.cell, false);
  };
  return (
    <div class={`pcollapsed-row ${props.class}`} tabindex="-1" onContextMenu={e => props.openMenu(e)}
      role="group" aria-label={`Collapsed cell ${props.index + 1}: ${cellTitle(props.cell)}`} ref={el => places.setBlock(props.cell.id, el)}>
      <div class="gcell">
        <button class="pg-chevron" title="Expand" aria-label={`Expand cell ${props.index + 1}`} onClick={expand}><ChevronRight size={12} /></button>
      </div>
      <div class="pg-collapsed" onClick={expand}>
        <StateIcon cell={props.cell} />
        <span class="pg-preview">{cellTitle(props.cell)}</span>
        <CellRunInfo cell={props.cell} index={props.index} parts={props.parts} />
      </div>
      {props.widthHandle}
    </div>
  );
}
