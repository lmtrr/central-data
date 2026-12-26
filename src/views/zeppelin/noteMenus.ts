import type { MenuItem } from "../../components/PopupMenu";
import { copyOrReport } from "../../clipboard";
import { openLink } from "../../links";
import { columnWidth, isCollapsed } from "../../zeppelin/cellConfig";
import { isExecuting } from "../../zeppelin/runState";
import { noteLink, sharedNoteLink } from "../../zeppelin/noteList";
import { serverMenu } from "../../zeppelin/serverSetup";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { isDisabled } from "./CellStatus";
import type { CellParts } from "./cellParts";
import type { NotePanels } from "./notePanels";

const WIDTH_CHOICES = [["Full", 12], ["3/4", 9], ["2/3", 8], ["1/2", 6], ["1/3", 4], ["1/4", 3]] as const;
const COPY_LABEL_LENGTH = 64;
const SEPARATOR: MenuItem = { label: "", separator: true };

type MenuParts = Pick<CellParts, "conn" | "notebook" | "configs" | "visibility" | "structure" | "moves" | "selection" | "runs" | "interpreterMenu">;

/** The menu of one cell. */
export function cellMenu(parts: MenuParts, p: ZeppelinParagraph, showHistory: (pid: string) => void): MenuItem[] {
  const { notebook: { cells, ids, editor }, configs, visibility, structure, moves, selection, runs, interpreterMenu } = parts;
  const { isHidden, hideInNote } = visibility;
  // Another user can remove the cell while its menu is open.
  const atCell = (action: (index: number) => unknown) => () => {
    const index = ids().indexOf(p.id);
    if (index >= 0) void action(index);
  };
  const isFirst = ids()[0] === p.id;
  const isLast = ids().at(-1) === p.id;
  const copies = selection.copies().length;
  return [
    { label: "Run Above", disabled: isFirst, onClick: atCell((index) => runs.runCells(cells().slice(0, index))) },
    { label: "Run Through This Cell", onClick: atCell((index) => runs.runCells(cells().slice(0, index + 1))) },
    { label: "Run Below", disabled: isLast, onClick: atCell((index) => runs.runCells(cells().slice(index + 1))) },
    { label: "Restart Interpreter…", onClick: () => void interpreterMenu.restart(p.id) },
    SEPARATOR,
    { label: "Duplicate Cell", onClick: atCell((index) => structure.insert([structure.copy(p)], index + 1)) },
    { label: "Split at Cursor", disabled: editor(p.id)?.cursor() === undefined || isExecuting(p.status) || !!runs.queue(),
      onClick: () => void structure.split(p.id) },
    { label: copies ? `Paste Below (${copies})` : "Paste Below", disabled: !copies,
      onClick: atCell((index) => structure.insert(selection.copies(), index + 1)) },
    { label: "Move Up", disabled: isFirst, onClick: () => void moves.move(p.id, -1) },
    { label: "Move Down", disabled: isLast, onClick: () => void moves.move(p.id, 1) },
    SEPARATOR,
    { label: isHidden(p, "code") ? "Show Code" : "Hide Code", onClick: () => hideInNote(p, "code", !isHidden(p, "code")) },
    { label: isHidden(p, "result") ? "Show Result" : "Hide Result", onClick: () => hideInNote(p, "result", !isHidden(p, "result")) },
    { label: isDisabled(p) ? "Enable Cell" : "Disable Cell", disabled: isExecuting(p.status),
      onClick: () => configs.change([p.id], (config) => ({ ...config, enabled: isDisabled(p) })) },
    { label: "Width", submenu: WIDTH_CHOICES.map(([label, columns]) => ({
      label, checked: columnWidth(p.config) === columns, onClick: () => configs.setColumns(p.id, columns),
    })) },
    { label: "Local History", onClick: () => showHistory(p.id) },
    SEPARATOR,
    { label: "Delete…", danger: true, onClick: () => void structure.remove(p.id) },
  ];
}

interface CopiedText { texts: () => string[]; clear: () => void }

/** The "More" menu of the note. */
export function noteMenu(parts: MenuParts, panels: NotePanels, copied: CopiedText): MenuItem[] {
  const { conn, notebook: { cells, ids, noteId }, visibility } = parts;
  const { isHidden, hideInTab, collapseAll } = visibility;
  const disabled = !ids().length;
  const all = (test: (p: ZeppelinParagraph) => boolean) => !disabled && cells().every(test);
  const allCode = all((p) => isHidden(p, "code"));
  const allResult = all((p) => isHidden(p, "result"));
  const allCollapsed = all((p) => isCollapsed(p.config ?? undefined));
  return [
    { label: "Data Explorer", checked: panels.explorer.isOpen(), onClick: panels.explorer.toggle },
    { label: "Run History", checked: panels.runHistory.isOpen(), onClick: panels.runHistory.toggle },
    { label: "Spark Activity", checked: panels.activity.isOpen(), onClick: panels.activity.toggle },
    SEPARATOR,
    { label: allCode ? "Show All Code" : "Hide All Code", disabled, onClick: () => hideInTab(ids(), "code", !allCode) },
    { label: allResult ? "Show All Output" : "Hide All Output", disabled, onClick: () => hideInTab(ids(), "result", !allResult) },
    { label: allCollapsed ? "Expand All" : "Collapse All", disabled, onClick: () => collapseAll(!allCollapsed) },
    SEPARATOR,
    { label: "Cell Templates", checked: panels.templates.isOpen(), onClick: panels.templates.toggle },
    { label: "Copied Text", disabled: !copied.texts().length, submenu: [
      ...copied.texts().map((text) => ({
        label: text.replace(/\s+/g, " ").slice(0, COPY_LABEL_LENGTH), onClick: () => copyOrReport(text),
      })),
      { label: "Clear Copied Text", onClick: copied.clear },
    ] },
    { label: "Language Servers", submenu: serverMenu() },
    SEPARATOR,
    { label: "Open in Browser", onClick: () => void openLink(noteLink(conn(), noteId)) },
    { label: "Copy Link", onClick: () => copyOrReport(sharedNoteLink(conn(), noteId)) },
  ];
}
