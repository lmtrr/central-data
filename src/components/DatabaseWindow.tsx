import { createMemo, createSignal, For, Index, Show, type JSX } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Columns from "lucide-solid/icons/columns-3";
import Copy from "lucide-solid/icons/copy";
import Database from "lucide-solid/icons/database";
import TableIcon from "lucide-solid/icons/table";
import type { Connection } from "../connections/types";
import { copyOrReport } from "../clipboard";
import { openContextMenu } from "../contextmenu";
import { formatTime } from "../format";
import { state } from "../store";
import { treeIndent } from "../tree";
import { loadedNoteTitle } from "../zeppelin/noteList";
import { shareSnapshot, snapshots } from "../zeppelin/workspaceStore";
import FilterField from "./FilterField";
import { focusFirstRow, moveInTree, treeKeyHandler } from "./treeKeys";
import TypeIcon from "./TypeIcon";

type Snapshot = ReturnType<typeof snapshots>[number];
type Table = Snapshot["tables"][number];
type Field = Table["fields"][number];

interface RowProps {
  key: string;
  depth: number;
  name: string;
  icon: JSX.Element;
  detail?: string;
  title?: string;
  class?: string;
  open?: boolean;
  checked?: boolean;
  onClick?: () => void;
  /** The menu item that copies the name of the row. */
  copyLabel?: string;
}

const SHARE_HINT = "Spark SQL cells of the other notes on this connection complete the names of these tables.";

const fieldDetail = (field: Field) => (field.partition ? `${field.type} · Partition key` : field.type);

export default function DatabaseWindow() {
  const [filter, setFilter] = createSignal("");
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const [selected, setSelected] = createSignal<string | null>(null);
  let tree: HTMLDivElement | undefined;

  const query = () => filter().trim().toLowerCase();
  const matches = (table: Table) =>
    [table.path, ...table.fields.map((f) => f.name)].some((text) => text.toLowerCase().includes(query()));

  const connections = createMemo(() => state.connections.filter((c) => c.type === "zeppelin" && c.enabled !== false));
  const saved = createMemo(() => new Map(connections().map((c) => [c.id, snapshots(c.id)])));
  const isEmpty = () => [...saved().values()].every((list) => list.length === 0);
  const shown = createMemo(() => {
    if (query() === "") return saved();
    return new Map([...saved()].map(([id, list]) => [id, list
      .map((snapshot) => ({ ...snapshot, tables: snapshot.tables.filter(matches) }))
      .filter((snapshot) => snapshot.tables.length > 0)]));
  });
  const shownConnections = createMemo(() => connections().filter((c) => query() === "" || shown().get(c.id)?.length));

  const isOpen = (key: string, byDefault = false) => query() !== "" || (expanded()[key] ?? byDefault);
  function toggle(key: string, byDefault = false) {
    // The filter keeps all rows open, so a change would show only after the filter is clear.
    if (query() !== "") return;
    setExpanded((all) => ({ ...all, [key]: !isOpen(key, byDefault) }));
  }

  const onKeyDown = treeKeyHandler((e, row) => {
    if (e.key !== " ") return moveInTree(e, row);
    row.click();
    return true;
  });

  function openRowMenu(e: MouseEvent, { key, name, copyLabel }: RowProps) {
    if (!copyLabel) return;
    setSelected(key);
    openContextMenu(e, [{ label: copyLabel, icon: Copy, onClick: () => copyOrReport(name) }]);
  }

  function Row(props: RowProps) {
    return (
      <div
        class={`tree-item ${props.class ?? ""} ${selected() === props.key ? "selected" : ""}`}
        role="treeitem"
        aria-level={props.depth + 1}
        aria-selected={selected() === props.key}
        aria-expanded={props.open}
        aria-checked={props.checked}
        title={props.title ?? [props.name, props.detail].filter(Boolean).join("\n")}
        data-depth={props.depth}
        style={{ "padding-left": `calc(${treeIndent(props.depth)}px + var(--s-2))` }}
        tabIndex={0}
        onFocus={() => setSelected(props.key)}
        onClick={() => props.onClick?.()}
        onContextMenu={(e) => openRowMenu(e, props)}
      >
        <span class="tree-chev">
          <Show when={props.open !== undefined}>
            {props.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </Show>
        </span>
        <span class="tree-ic">{props.icon}</span>
        <span class="name">{props.name}</span>
        <Show when={props.detail}><span class="tree-muted">{props.detail}</span></Show>
      </div>
    );
  }

  function EmptyRow(props: { parent: string; depth: number; text: string }) {
    return <Row key={`${props.parent}:empty`} class="muted" depth={props.depth} name={props.text} icon={null} />;
  }

  function TableRows(props: { table: Table; parent: string }) {
    const key = () => `${props.parent}/${props.table.path}`;
    return (
      <>
        <Row key={key()} depth={2} name={props.table.path} icon={<TableIcon size={16} class="tree-icon" />}
          open={isOpen(key())} onClick={() => toggle(key())} copyLabel="Copy Table Name" />
        <Show when={isOpen(key())}>
          <For each={props.table.fields} fallback={<EmptyRow parent={key()} depth={3} text="No saved columns" />}>
            {(field) => (
              <Row key={`${key()}/${field.name}`} class="column" depth={3} name={field.name} detail={fieldDetail(field)} copyLabel="Copy Column Name"
                icon={<Columns size={16} class="tree-icon" />} />
            )}
          </For>
        </Show>
      </>
    );
  }

  function SnapshotRows(props: { connection: Connection; snapshot: Snapshot }) {
    const key = () => `${props.connection.id}/${props.snapshot.note}`;
    const isShared = () => props.snapshot.shared === true;
    const title = loadedNoteTitle(() => props.connection, () => props.snapshot.note);
    return (
      <>
        <Row key={key()} depth={1} name={title() ?? `Note ${props.snapshot.note}`} detail={formatTime(props.snapshot.saved)}
          icon={<Database size={16} class="tree-icon" />} open={isOpen(key())} onClick={() => toggle(key())} />
        <Show when={isOpen(key())}>
          <Row key={`${key()}:share`} depth={2} name="Share for completion" title={SHARE_HINT} checked={isShared()}
            icon={<input type="checkbox" checked={isShared()} tabIndex={-1} aria-hidden="true" />}
            onClick={() => shareSnapshot(props.connection.id, props.snapshot.note, !isShared())} />
          <For each={props.snapshot.tables} fallback={<EmptyRow parent={key()} depth={2} text="No saved tables" />}>
            {(table) => <TableRows table={table} parent={key()} />}
          </For>
        </Show>
      </>
    );
  }

  return (
    <section class="database-window" aria-label="Databases">
      <div class="explorer-header"><span class="explorer-title">Databases</span></div>
      <FilterField label="Filter tables or columns" value={filter()} onChange={setFilter} onArrowDown={() => focusFirstRow(tree)} />
      <Show when={isEmpty()}>
        <div class="tree-empty">
          <p>This panel shows the tables and columns that you save from your notes.</p>
          <p>{connections().length === 0
            ? "Add or enable a Zeppelin connection to start."
            : "To fill it, open a note and select Data Explorer > Workspace > Save metadata."}</p>
        </div>
      </Show>
      <Show when={!isEmpty() && shownConnections().length === 0}>
        <div class="tree-empty">No tables or columns match</div>
      </Show>
      <Show when={!isEmpty()}>
        <div ref={tree} class="tree" role="tree" aria-label="Databases" onKeyDown={onKeyDown}>
          <For each={shownConnections()}>
            {(connection) => (
              <>
                <Row key={connection.id} depth={0} name={connection.name} icon={<TypeIcon type={connection.type} />}
                  open={isOpen(connection.id, true)} onClick={() => toggle(connection.id, true)} />
                <Show when={isOpen(connection.id, true)}>
                  {/* Index keeps the row and its focus when the sharing of the snapshot changes. */}
                  <Index each={shown().get(connection.id)} fallback={<EmptyRow parent={connection.id} depth={1} text="No saved metadata" />}>
                    {(snapshot) => <SnapshotRows connection={connection} snapshot={snapshot()} />}
                  </Index>
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}
