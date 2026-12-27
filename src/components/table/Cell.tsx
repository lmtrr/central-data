import { For, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { openLink } from "../../links";
import Meter from "../Meter";
import { StatusLabel } from "../StatusIcon";
import { cellText, countText, exactText, isRightAligned, type CellKind, type Col } from "./columns";

const CELL_ICON_SIZE = 14;
const PERCENT_TOTAL = 100;
const SKELETON_ROWS = 6;
// Different widths make the bars look like text.
const SKELETON_WIDTHS = ["72%", "48%", "60%", "36%", "54%"];

export function Cell<T>(props: { col: Col<T>; row: T; offset?: string; marked: boolean; span?: number }) {
  const raw = () => {
    const value = props.col.accessor(props.row);
    return typeof value === "string" && props.col.maxChars ? value.slice(0, props.col.maxChars) : value;
  };
  const kind = () => props.col.kind ?? "text";
  const title = () => {
    const v = raw();
    if (v == null) return undefined;
    if (typeof v === "object") return JSON.stringify(v);
    return kind() === "duration" ? exactText("duration", v) : String(v);
  };
  return (
    <td class={isRightAligned(kind()) ? "num" : ""} title={title()} colSpan={props.span}
      classList={{ frozen: props.offset !== undefined, marked: props.marked }} style={{ left: props.offset }}>
      <Show when={props.col.icon?.(props.row)}>
        {(icon) => <span class="cell-icon"><Dynamic component={icon()} size={CELL_ICON_SIZE} /></span>}
      </Show>
      {renderCell(kind(), raw(), props)}
    </td>
  );
}

function renderCell<T>(kind: CellKind, raw: unknown, props: { col: Col<T>; row: T }): JSX.Element {
  switch (kind) {
    case "status":
      if (raw == null) return <>—</>;
      return <StatusLabel status={String(raw)} tone={props.col.tone?.(props.row)} />;
    case "progress": {
      const done = Number(raw ?? NaN);
      // An old ResourceManager can send NaN.
      if (Number.isNaN(done)) return <>—</>;
      const total = props.col.progressTotal?.(props.row) ?? PERCENT_TOTAL;
      const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
      return (
        <span class="progress-cell">
          {props.col.progressTotal ? `${done}/${total}` : `${done} %`}
          <span class="progress-bar"><span class="fill" style={{ width: `${pct}%` }} /></span>
        </span>
      );
    }
    case "usage": {
      const text = cellText(kind, raw);
      const { used, total } = props.col.usage?.(props.row) ?? {};
      if (used == null || !total) return <>{text}</>;
      return (
        <span class="usage-cell">
          <Meter label={props.col.header} text={text} used={used} total={total} neutral={props.col.neutral} />
          {text}
        </span>
      );
    }
    case "link": {
      const url = props.col.href?.(props.row);
      if (!url) return <span class="link">{cellText(kind, raw)}</span>;
      return (
        <span class="link" role="link" tabIndex={0} onClick={() => void openLink(url)}
          onKeyDown={(e) => { if (e.key === "Enter") void openLink(url); }}>
          {cellText(kind, raw)}
        </span>
      );
    }
    // A copy and an export keep the plain digits.
    case "count":
      return <>{countText(raw)}</>;
    default:
      return <>{cellText(kind, raw)}</>;
  }
}

/** The rows that a table shows before its first data. */
export function SkeletonRows(props: { columns: number; hasChooser: boolean }) {
  const cells = () => Array.from({ length: Math.max(props.columns, 1) });
  return (
    <For each={Array.from({ length: SKELETON_ROWS })}>
      {(_row, row) => (
        <tr class="skeleton" aria-hidden="true">
          <For each={cells()}>
            {(_cell, column) => (
              <td colSpan={props.hasChooser && column() === cells().length - 1 ? 2 : undefined}>
                <span class="skeleton-bar" style={{ width: SKELETON_WIDTHS[(row() + column()) % SKELETON_WIDTHS.length] }} />
              </td>
            )}
          </For>
        </tr>
      )}
    </For>
  );
}
