import ChevronDown from "lucide-solid/icons/chevron-down";
import DateRangeFilter from "../../components/DateRangeFilter";
import FilterInput from "../../components/FilterInput";
import MenuButton from "../../components/MenuButton";
import type { Connection } from "../../connections/types";
import { APP_STATES, type AppList } from "./appList";

const LIMITS = [
  { label: "50", value: 50 },
  { label: "100", value: 100 },
  { label: "500", value: 500 },
  { label: "All", value: null },
] as const;

const STATE_LABELS = { RUNNING: "Running", COMPLETED: "Completed" } as const;

export default function AppToolbar(props: { conn: Connection; list: AppList }) {
  const stateItems = () => APP_STATES.map((state) => ({
    label: STATE_LABELS[state], checked: props.list.states().has(state), onClick: () => props.list.toggleState(state),
  }));
  const limitItems = () => LIMITS.map(({ label, value }) => ({
    label, checked: props.list.limit() === value, onClick: () => props.list.setLimit(value),
  }));

  return (
    <div class="toolbar">
      <FilterInput placeholder="Filter" value={props.list.filter()} onChange={props.list.setFilter} />
      <MenuButton items={stateItems()}>State <ChevronDown size={12} /></MenuButton>
      <MenuButton items={limitItems()}>
        Limit: {LIMITS.find((l) => l.value === props.list.limit())?.label ?? "All"} <ChevronDown size={12} />
      </MenuButton>
      <DateRangeFilter label="Started" settingKey={`started:${props.conn.id}`} onChange={(range) => { props.list.setStarted(range); }} />
      <DateRangeFilter label="Finished" settingKey={`finished:${props.conn.id}`} onChange={(range) => { props.list.setFinished(range); }} />
    </div>
  );
}
