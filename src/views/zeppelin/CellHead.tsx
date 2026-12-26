import ChevronDown from "lucide-solid/icons/chevron-down";
import Ellipsis from "lucide-solid/icons/ellipsis";
import { placeBelow } from "../../components/menuPlace";
import CellGrip from "./CellGrip";
import type { CellPartProps } from "./cellParts";
import CellRunInfo from "./CellRunInfo";

/** The title of an open cell, its run information and its actions. */
export default function CellHead(props: CellPartProps) {
  const { places, edits, configs, visibility, moves, selection } = props.parts;
  const pid = () => props.cell.id;
  const select = () => places.setSelected(pid());
  // The Zeppelin page shows a title only with this setting.
  function showOnServer(hasTitle: boolean) {
    if ((props.cell.config?.title === true) !== hasTitle) configs.change([pid()], config => ({ ...config, title: hasTitle }));
  }
  return (
    <div class="ptitle-row">
      <div class="gcell">
        <button
          class="pg-chevron"
          title="Collapse"
          onClick={(e) => { e.stopPropagation(); visibility.setCollapsed(props.cell, true); }}
        ><ChevronDown size={12} /></button>
      </div>
      <input
        class="para-title"
        value={props.cell.title ?? ""}
        placeholder="Add title"
        onInput={(e) => edits.editTitle(pid(), e.currentTarget.value)}
        onChange={(e) => showOnServer(e.currentTarget.value.trim() !== "")}
        onBlur={() => void edits.flushTitle(pid())}
        onFocus={select}
        onClick={(e) => { e.stopPropagation(); select(); }}
      />
      <CellRunInfo {...props} />
      <div class="para-head-row" classList={{ "has-checked": selection.marked().has(pid()) }}>
        <CellGrip cellId={pid()} layout={places.layout} showTarget={props.parts.showDrop}
          move={delta => void moves.move(pid(), delta)} />
        <input type="checkbox" aria-label={`Select cell ${props.index + 1} for execution`}
          checked={selection.marked().has(pid())} onChange={e => selection.mark(pid(), e.currentTarget.checked)} />
        <button
          class="icon-btn para-menu-btn"
          title="Cell actions"
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            props.parts.openMenu({ ...placeBelow(e.currentTarget), pid: pid() });
          }}
        ><Ellipsis size={13} /></button>
      </div>
    </div>
  );
}
