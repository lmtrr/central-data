import { createMemo, createSignal, type JSX, onCleanup, Show, untrack } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Clock from "lucide-solid/icons/clock";
import Ellipsis from "lucide-solid/icons/ellipsis";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import Play from "lucide-solid/icons/play";
import Square from "lucide-solid/icons/square";
import X from "lucide-solid/icons/x";
import CodeEditor from "../../components/CodeEditor";
import { placeBelow, type MenuPlace } from "../../components/menuPlace";
import type { MenuItem } from "../../components/PopupMenu";
import type { Connection } from "../../connections/types";
import { openContextMenu } from "../../contextmenu";
import { reportInfo } from "../../status";
import type { formEdits } from "../../zeppelin/forms";
import { cellTitle } from "../../zeppelin/directive";
import { columnWidth, FULL_WIDTH_COLUMNS, isCollapsed, withOutputHeight } from "../../zeppelin/cellConfig";
import { isExecuting } from "../../zeppelin/runState";
import type { notebookIntelligence } from "../../zeppelin/intelligence";
import { resolveInterpreter } from "../../zeppelin/interpreters";
import { withSavedChart } from "../../zeppelin/savedChart";
import { serverKey } from "../../zeppelin/serverClock";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import CellForms from "./CellForms";
import CellGrip from "./CellGrip";
import { CellProgress, glyph, isDisabled, RunInfo, StateIcon } from "./CellStatus";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import type { createCellMoves } from "./cellMoves";
import type { createCellPlaces } from "./cellPlaces";
import type { createCellRuns } from "./cellRuns";
import type { createCellSelection } from "./cellSelection";
import type { createCellStructure } from "./cellStructure";
import type { createCellVisibility } from "./cellVisibility";
import type { createInterpreterMenu } from "./interpreterMenu";
import type { Notebook } from "./notebook";
import type { createNoteInterpreters } from "./noteInterpreters";
import ResizeHandle from "./ResizeHandle";
import ResultView from "./ResultView";
import type { createRunTimes } from "./runTimes";

const INITIAL_CELLS = 12;
const RECYCLE_THRESHOLD = 100;
const PERCENT_MAX = 100;

/** The parts of the notebook that its cells use. */
export interface CellParts {
  conn: () => Connection;
  notebook: Notebook;
  places: ReturnType<typeof createCellPlaces>;
  edits: ReturnType<typeof createCellEdits>;
  configs: ReturnType<typeof createCellConfigs>;
  visibility: ReturnType<typeof createCellVisibility>;
  structure: ReturnType<typeof createCellStructure>;
  moves: ReturnType<typeof createCellMoves>;
  selection: ReturnType<typeof createCellSelection>;
  runs: ReturnType<typeof createCellRuns>;
  runTimes: ReturnType<typeof createRunTimes>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  interpreterMenu: ReturnType<typeof createInterpreterMenu>;
  forms: ReturnType<typeof formEdits>;
  intelligence: ReturnType<typeof notebookIntelligence>;
  passwords: (pid: string) => ReadonlySet<string> | undefined;
  wrap: () => boolean;
  /** The place between two cells that shows its buttons. */
  isGapVisible: (index: number) => boolean;
  showGap: (index: number | null) => void;
  /** The class that marks the place of a dragged cell. */
  dropMark: (index: number) => string;
  showDrop: (index: number | undefined) => void;
  menuItems: (cell: ZeppelinParagraph) => MenuItem[];
  openMenu: (menu: MenuPlace & { pid: string }) => void;
  reveal: (pid: string) => void;
  editCode: (pid: string) => Promise<void>;
  /** The text or the problems of a cell changed. */
  edited: () => void;
  focused: (pid: string) => void;
  copied: (text: string) => void;
}

// Polling reports the end of a run before the app reads its output and finish time.
function awaitsOutput(p: ZeppelinParagraph): boolean {
  return isExecuting(p.status) || (!p.results && !p.dateFinished);
}

function blockState(p: ZeppelinParagraph): string {
  if (p.status === "ERROR") return "failed";
  return isExecuting(p.status) ? "running" : "";
}

/** The place for a new cell. The last gap has no cell below it. */
export function CellGap(props: { index: number; parts: CellParts }) {
  const { structure, isGapVisible, showGap, notebook: { ids } } = props.parts;
  const isBetween = () => props.index > 0 && props.index < ids().length;
  return (
    <div class={`pg-gap ${isGapVisible(props.index) ? "visible" : ""}`}
      onMouseEnter={() => showGap(props.index)} onMouseLeave={() => showGap(null)}>
      <Show when={isGapVisible(props.index)}>
        <div class="pg-pill">
          <button onClick={() => void structure.add(props.index)}>+ Insert cell <span class="kbd">⌃⌥B</span></button>
          <Show when={isBetween()}>
            <button onClick={() => void structure.joinWithNext(ids()[props.index - 1])}>Join cells <span class="kbd">⇧⌘M</span></button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function RunButton(props: { cell: ZeppelinParagraph; index: number; toggle: () => void }) {
  // Another client can disable a cell that runs. Its button must still cancel the run.
  const isBlocked = () => isDisabled(props.cell) && !isExecuting(props.cell.status);
  return (
    <button
      class="pg-glyph"
      title={isBlocked() ? "This cell is disabled" : isExecuting(props.cell.status) ? "Cancel" : "Run cell"}
      disabled={isBlocked()}
      aria-label={`${isExecuting(props.cell.status) ? "Cancel" : "Run"} cell ${props.index + 1}`}
      onClick={(e) => { e.stopPropagation(); props.toggle(); }}
    >
      <Show when={glyph(props.cell) === "finished"}><Check size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "error"}><X size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "running"}><LoaderCircle size={14} class="spin i-state" /><Square size={14} class="i-hover" /></Show>
      <Show when={glyph(props.cell) === "pending"}><Clock size={14} /></Show>
      <Show when={glyph(props.cell) === "ready"}><Play size={14} /></Show>
    </button>
  );
}

interface ContentProps {
  pid: string;
  index: number;
  parts: CellParts;
  widthHandle: JSX.Element;
  /** The user used this cell, so it keeps its editor. */
  interact: () => void;
  isUsed: () => boolean;
  /** Replaces the content by an empty place of the same height. */
  unmount: (height: number) => void;
}

function CellContent(props: ContentProps) {
  const { pid, parts } = props;
  const { places, edits, configs, visibility, moves, selection, runs, runTimes, interpreters, interpreterMenu, forms, intelligence } = parts;
  const { cell, ids } = parts.notebook;
  const { selected, setSelected } = places;
  const { drafts } = edits;
  const editor = intelligence.editor(pid);
  let resultHeight = 0;
  const p = createMemo<ZeppelinParagraph>(last => cell(pid) ?? last, cell(pid)!);
  // The server reports the progress of one cell at a time.
  const progress = createMemo<number>(last => {
    if (p().status !== "RUNNING") return 0;
    const reported = runs.progress();
    return reported?.id === pid ? reported.percent : last;
  }, 0);
  const openCellMenu = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest(".cm-editor") || window.getSelection()?.toString()) return;
    setSelected(pid);
    openContextMenu(e, parts.menuItems(p()));
  };
  const chooseInterpreter = (button: HTMLElement) => {
    setSelected(pid);
    void interpreterMenu.open(pid, button);
  };
  const runInfo = () => <RunInfo cell={p()} server={serverKey(parts.conn())} elapsed={runTimes.elapsed(pid)}
    interpreter={resolveInterpreter(p().text ?? "", interpreters.defaultGroup(), interpreters.groups())}
    busy={interpreterMenu.loading() === pid && !interpreters.groups()} locked={runs.isLocked(p())} chooseInterpreter={chooseInterpreter} />;
  return (
    <>
      <CellGap index={props.index} parts={parts} />
      <Show
        when={!isCollapsed(p().config ?? undefined)}
        fallback={
          <div class={`pcollapsed-row ${selected() === pid ? "selected" : ""} ${blockState(p())} ${parts.dropMark(props.index)}`} tabindex="-1"
            onContextMenu={openCellMenu}
            role="group" aria-label={`Collapsed cell ${props.index + 1}: ${cellTitle(p())}`} ref={el => places.setBlock(pid, el)}>
            <div class="gcell">
              <button
                class="pg-chevron"
                title="Expand"
                aria-label={`Expand cell ${props.index + 1}`}
                onClick={() => { setSelected(pid); visibility.setCollapsed(p(), false); }}
              ><ChevronRight size={12} /></button>
            </div>
            <div
              class="pg-collapsed"
              onClick={() => { setSelected(pid); visibility.setCollapsed(p(), false); }}
            >
              <StateIcon cell={p()} />
              <span class="pg-preview">{cellTitle(p())}</span>
              {runInfo()}
            </div>
            {props.widthHandle}
          </div>
        }
      >
        <div
          class={`pblock ${selected() === pid ? "selected" : ""} ${blockState(p())} ${parts.dropMark(props.index)}`}
          ref={el => {
            places.setBlock(pid, el);
            places.watch(el, measured => {
              if (props.isUsed() || selected() === pid || ids().length < RECYCLE_THRESHOLD || drafts.has(pid) ||
                edits.rev(pid) || isExecuting(p().status) || el.contains(document.activeElement) ||
                p().results?.msg?.some(m => m.type !== "TEXT")) return;
              props.unmount(measured);
            });
          }}
          onFocusIn={() => props.interact()}
          onPointerDown={() => props.interact()}
          tabindex="-1"
          onClick={() => setSelected(pid)}
          onContextMenu={openCellMenu}
        >
          <div class="pbody">
            <div class="ptitle-row">
              <div class="gcell">
                <button
                  class="pg-chevron"
                  title="Collapse"
                  onClick={(e) => { e.stopPropagation(); visibility.setCollapsed(p(), true); }}
                ><ChevronDown size={12} /></button>
              </div>
              <input
                class="para-title"
                value={p().title ?? ""}
                placeholder="Add title"
                onInput={(e) => edits.editTitle(pid, e.currentTarget.value)}
                onBlur={() => void edits.flushTitle(pid)}
                onFocus={() => setSelected(pid)}
                onClick={(e) => { e.stopPropagation(); setSelected(pid); }}
              />
              {runInfo()}
              <div class="para-head-row" classList={{ "has-checked": selection.marked().has(pid) }}>
                <CellGrip cellId={pid} layout={places.layout} showTarget={parts.showDrop}
                  move={delta => void moves.move(pid, delta)} />
                <input type="checkbox" aria-label={`Select cell ${props.index + 1} for execution`}
                  checked={selection.marked().has(pid)} onChange={e => selection.mark(pid, e.currentTarget.checked)} />
                <button
                  class="icon-btn para-menu-btn"
                  title="Cell actions"
                  aria-haspopup="menu"
                  onClick={(e) => {
                    e.stopPropagation();
                    parts.openMenu({ ...placeBelow(e.currentTarget), pid });
                  }}
                ><Ellipsis size={13} /></button>
              </div>
            </div>
            <div class="pcode-row">
              <div class={`pgutter ${glyph(p())}`}>
                <div class="pg-line1">
                  <RunButton cell={p()} index={props.index} toggle={() => runs.toggle(p())} />
                </div>
              </div>
              <div class="pcode">
                <Show when={p().status === "RUNNING"}>
                  <CellProgress label={`Progress of cell ${props.index + 1}`} percent={progress()} />
                </Show>
                <Show when={!visibility.isHidden(p(), "code")}>
                  <CodeEditor
                    value={p().text ?? ""}
                    interpreter={editor.interpreter()}
                    resolve={text => interpreters.resolver()(text)}
                    extensions={editor.extensions()}
                    onEdit={(text, original) => { props.interact(); drafts.edit(p(), { text }, original); parts.edited(); }}
                    onDiagnostics={parts.edited}
                    onCopySelection={parts.copied}
                    wrap={parts.wrap()}
                    onSave={(text) => edits.editText(pid, text)}
                    handleRef={(handle) => places.registerEditor(pid, handle)}
                    onRun={() => void runs.run(pid)}
                    onFocus={() => {
                      setSelected(pid);
                      parts.focused(pid);
                      editor.focus();
                    }}
                    onEscape={() => places.focusBlock(pid)}
                    onLeave={(direction) => places.leaveEditor(pid, direction)}
                  />
                </Show>
                <Show when={visibility.isEmptyCell(p())}>
                  <button class="show-code" onClick={() => void parts.editCode(pid)}>Show code</button>
                </Show>
                <CellForms cell={p()} passwords={parts.passwords(pid)} value={name => forms.value(p(), name)}
                  edit={(name, value) => forms.edit(p(), name, value)}
                  disabled={runs.isLocked(p())} run={() => void runs.run(pid)}
                  onFocus={() => setSelected(pid)} />
                <Show when={!visibility.isHidden(p(), "result") && (p().results?.msg?.length ?? 0) > 0} fallback={
                  <Show when={!visibility.isHidden(p(), "result") && awaitsOutput(p()) && resultHeight}>
                    <div class="result-pending" style={{ "min-height": `${resultHeight}px` }}
                      ref={() => onCleanup(() => { resultHeight = 0; })} />
                  </Show>
                }>
                  {/* The cleanup runs before the old output leaves the page, so its height is still correct. */}
                  <div onDblClick={() => { if (visibility.isHidden(p(), "code")) void parts.editCode(pid); }} ref={el => onCleanup(() => {
                    resultHeight = untrack(() => isExecuting(p().status)) ? el.offsetHeight : 0;
                  })}>
                    <ResultView results={p().results} noteKey={parts.notebook.tabKey} paragraphId={pid}
                      config={p().config}
                      setHeight={(index, height, type) => configs.change([pid], config => withOutputHeight(config, index, height, type))}
                      setChart={(index, chart) => configs.change([pid], config => withSavedChart(config, index, chart), true)}
                      source={p().text ?? ""} select={async (from, to, source) => {
                        parts.reveal(pid);
                        if (!await places.handles.get(pid)?.select(from, to, source)) reportInfo("The code changed. Run the cell again.");
                      }} />
                  </div>
                </Show>
              </div>
            </div>
          </div>
          {props.widthHandle}
        </div>
      </Show>
    </>
  );
}

export default function NotebookCell(props: { pid: string; index: number; parts: CellParts }) {
  const { pid } = props;
  const { places, configs, notebook: { cell, ids } } = props.parts;
  const initial = ids().length >= RECYCLE_THRESHOLD ? 1 : INITIAL_CELLS;
  const [mounted, setMounted] = createSignal(places.needsEditor(pid) || props.index < initial);
  let height: string | undefined;
  let interacted = false;
  places.setMount(pid, () => setMounted(true));
  const [previewColumns, setPreviewColumns] = createSignal<number>();
  const columns = createMemo(() => previewColumns() ?? columnWidth(cell(pid)?.config));
  const shownColumns = () => places.narrow() ? FULL_WIDTH_COLUMNS : columns();
  let wrapper!: HTMLDivElement;

  return (
    <div class="pcell" classList={{ beside: shownColumns() < FULL_WIDTH_COLUMNS }} ref={wrapper}
      style={{ width: `${shownColumns() / FULL_WIDTH_COLUMNS * PERCENT_MAX}%` }}>
      <Show when={mounted()} fallback={
        <div data-cell={pid} class="cell-placeholder" style={{ height }} ref={el => places.watch(el)} />
      }>
        <CellContent pid={pid} index={props.index} parts={props.parts}
          interact={() => { interacted = true; }} isUsed={() => interacted}
          unmount={measured => {
            height = `calc(${measured}px + var(--s-6))`;
            setMounted(false);
          }}
          widthHandle={
            <Show when={!places.narrow()}>
              <ResizeHandle orientation="vertical" label={`Width of cell ${props.index + 1}`}
                value={columns()} min={1} max={FULL_WIDTH_COLUMNS} step={1}
                measure={() => ({ value: columns(), pxPerUnit: wrapper.getBoundingClientRect().width / columns() })}
                preview={setPreviewColumns} save={value => configs.setColumns(pid, value)} />
            </Show>
          } />
      </Show>
    </div>
  );
}
