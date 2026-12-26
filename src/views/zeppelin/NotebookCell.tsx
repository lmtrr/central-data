import { createMemo, createSignal, type JSX, Show } from "solid-js";
import CodeEditor from "../../components/CodeEditor";
import { openContextMenu } from "../../contextmenu";
import { columnWidth, FULL_WIDTH_COLUMNS, isCollapsed } from "../../zeppelin/cellConfig";
import { isExecuting } from "../../zeppelin/runState";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import CellForms from "./CellForms";
import { CellProgress, glyph } from "./CellStatus";
import ResizeHandle from "./ResizeHandle";
import CellGap from "./CellGap";
import CellHead from "./CellHead";
import type { CellParts } from "./cellParts";
import CellResult from "./CellResult";
import CollapsedCell from "./CollapsedCell";
import RunButton from "./RunButton";

const INITIAL_CELLS = 12;
const RECYCLE_THRESHOLD = 100;
const PERCENT_MAX = 100;

function blockState(p: ZeppelinParagraph): string {
  if (p.status === "ERROR") return "failed";
  return isExecuting(p.status) ? "running" : "";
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
  const { places, edits, visibility, runs, interpreters, forms, intelligence } = parts;
  const { cell, ids } = parts.notebook;
  const { selected, setSelected } = places;
  const { drafts } = edits;
  const editor = intelligence.editor(pid);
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
  const blockClass = () => `${selected() === pid ? "selected" : ""} ${blockState(p())} ${parts.dropMark(props.index)}`;
  const needsContent = (el: HTMLElement) => props.isUsed() || selected() === pid || ids().length < RECYCLE_THRESHOLD || drafts.has(pid) ||
    edits.rev(pid) || isExecuting(p().status) || el.contains(document.activeElement) ||
    p().results?.msg?.some(m => m.type !== "TEXT");
  return (
    <>
      <CellGap index={props.index} parts={parts} />
      <Show
        when={!isCollapsed(p().config ?? undefined)}
        fallback={<CollapsedCell cell={p()} index={props.index} parts={parts} class={blockClass()} openMenu={openCellMenu} widthHandle={props.widthHandle} />}
      >
        <div
          class={`pblock ${blockClass()}`}
          ref={el => {
            places.setBlock(pid, el);
            places.watch(el, measured => { if (!needsContent(el)) props.unmount(measured); });
          }}
          onFocusIn={() => props.interact()}
          onPointerDown={() => props.interact()}
          tabindex="-1"
          onClick={() => setSelected(pid)}
          onContextMenu={openCellMenu}
        >
          <div class="pbody">
            <CellHead cell={p()} index={props.index} parts={parts} />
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
                    label={`Code of cell ${props.index + 1}`}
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
                <CellResult cell={p()} index={props.index} parts={parts} />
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
