import { Index, Match, Switch } from "solid-js";
import type { StatusTone } from "../format";
import { StatusLabel } from "./StatusIcon";

const NO_VALUE = "—";
const MAX_COLUMN_CHARACTERS = 40;

interface DetailOptions {
  /** The value is a status, and shows the same icon and label as in a table. */
  status?: boolean;
  tone?: StatusTone;
  /** The value uses the full width when it is too long for one column. */
  wide?: boolean;
}

export type Detail = [label: string, value: string, options?: DetailOptions];

function DetailRow(props: { label: string; value: string; options?: DetailOptions }) {
  return (
    <div classList={{ wide: props.options?.wide && props.value.length > MAX_COLUMN_CHARACTERS }}>
      <dt>{props.label}</dt>
      <Switch fallback={<dd title={props.value}>{props.value}</dd>}>
        <Match when={props.value === NO_VALUE}><dd class="no-value">{props.value}</dd></Match>
        <Match when={props.options?.status}>
          <dd><StatusLabel status={props.value} tone={props.options?.tone} /></dd>
        </Match>
      </Switch>
    </div>
  );
}

// Each refresh makes new rows. Index keeps the nodes, so a text selection stays.
export default function DetailGrid(props: { rows: Detail[] }) {
  return (
    <dl class="detail-grid" tabIndex={0}>
      <Index each={props.rows}>
        {(row) => <DetailRow label={row()[0]} value={row()[1]} options={row()[2]} />}
      </Index>
    </dl>
  );
}
