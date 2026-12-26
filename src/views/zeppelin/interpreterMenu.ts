import { createSignal } from "solid-js";
import { placeBelow, type MenuPlace } from "../../components/menuPlace";
import type { MenuItem } from "../../components/PopupMenu";
import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import {
  fullInterpreterName, hasInterpreter, interpreterChange, noteDefaultName, resolveInterpreter, usesNoteDefault,
  withInterpreter, type InterpreterGroup,
} from "../../zeppelin/interpreters";
import { codeStart } from "../../zeppelin/directive";
import { restartInterpreter } from "../../zeppelin/restart";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { createCellRuns } from "./cellRuns";
import type { createCellStructure } from "./cellStructure";
import { LIVE_CLOSED } from "./messages";
import type { Notebook } from "./notebook";
import type { createNoteInterpreters } from "./noteInterpreters";

const WAIT_FOR_RUN = "Wait for the current run to finish before you change the default interpreter.";
const WAIT_FOR_DEFAULT = "Wait for the current change of the default interpreter to finish.";

interface OpenMenu extends MenuPlace {
  items: MenuItem[];
}

interface Options {
  edits: ReturnType<typeof createCellEdits>;
  runs: ReturnType<typeof createCellRuns>;
  structure: ReturnType<typeof createCellStructure>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
}

/** The menu that chooses the interpreter of a cell and the default of the note. */
export function createInterpreterMenu(notebook: Notebook, { edits, runs, structure, interpreters }: Options) {
  const { noteId, api, cell: cellById, editor, session, isDisposed } = notebook;
  const { copy } = structure;
  const { defaultGroup } = interpreters;
  const [menu, setMenu] = createSignal<OpenMenu>();
  const [loading, setLoading] = createSignal<string>();

  async function settleDefault(pid: string) {
    const p = cellById(pid);
    if (isDisposed() || !p || !defaultGroup() || !usesNoteDefault(copy(p).text)) return;
    await interpreters.settle();
  }

  async function restartCellInterpreter(pid: string) {
    try {
      const available = await interpreters.knownGroups();
      await settleDefault(pid);
      const p = cellById(pid);
      if (isDisposed() || !p) return;
      const interpreter = resolveInterpreter(copy(p).text, defaultGroup(), available);
      if (!interpreter) return reportError("Zeppelin did not give the default interpreter of the note.");
      const setting = available.find(({ name }) => name === interpreter.split(".")[0]);
      if (!setting) return reportError(`Zeppelin does not have the interpreter "${interpreter}".`);
      const confirmed = await confirmDialog({
        title: `Restart the interpreter "${setting.name}"?`,
        message: "Its running cells stop, and its variables are lost. Other notes can use the same interpreter.",
        confirmLabel: "Restart", danger: true,
      });
      if (!confirmed || isDisposed()) return;
      await restartInterpreter(api, setting.id, noteId);
    } catch (e) {
      if (!isDisposed()) reportError(e);
    }
  }

  function defaultChangeBlock(): string | undefined {
    if (!session()) return LIVE_CLOSED;
    if (runs.isBusy()) return WAIT_FOR_RUN;
    return interpreters.isChanging() ? WAIT_FOR_DEFAULT : undefined;
  }

  async function openInterpreterMenu(pid: string, button: HTMLElement) {
    if (loading() === pid) return;
    const place = placeBelow(button);
    setLoading(pid);
    // The menu does not wait for this read.
    const read = defaultGroup() ? interpreters.updateDefault() : undefined;
    try {
      const available = await interpreters.knownGroups();
      const p = cellById(pid);
      if (isDisposed() || !p || loading() !== pid || runs.isLocked(p)) return;
      const shownDefault = defaultGroup();
      const opened = { ...place, items: interpreterItems(p, available) };
      setMenu(opened);
      void read?.then(() => { if (defaultGroup() !== shownDefault) refreshMenu(opened, pid, available); });
    } catch (e) {
      if (!isDisposed()) reportError(e);
    } finally {
      setLoading(current => current === pid ? undefined : current);
    }
  }

  function refreshMenu(opened: OpenMenu, pid: string, available: InterpreterGroup[]) {
    const p = cellById(pid);
    if (p && menu() === opened) setMenu({ ...opened, items: interpreterItems(p, available) });
  }

  function interpreterItems(p: ZeppelinParagraph, available: InterpreterGroup[]): MenuItem[] {
    const { text } = copy(p);
    const noteDefault = defaultGroup();
    const current = fullInterpreterName(resolveInterpreter(text, noteDefault, available), available);
    const choices = available.map((group): MenuItem => {
      const items = group.interpreters.map(name => `${group.name}.${name}`).map(name => ({
        label: name, checked: name === current, onClick: () => void switchInterpreter(p.id, name),
      }));
      if (items.length === 1) return items[0];
      return { label: group.name, checked: items.some(item => item.checked), submenu: items };
    });
    const blocked = defaultChangeBlock();
    // Zeppelin 0.8 has no default group. There, a save of the default removes the other bindings of the note.
    if (!noteDefault) return choices;
    return [
      { label: `Note Default (${noteDefault})`, checked: !hasInterpreter(text), onClick: () => void switchInterpreter(p.id, null) },
      { label: "", separator: true },
      ...choices,
      { label: "", separator: true },
      { label: "Change Note Default", disabled: !!blocked, title: blocked, submenu: available.map(({ name }) => ({
        label: name, checked: name === noteDefault, onClick: () => void changeDefaultInterpreter(name),
      })) },
    ];
  }

  /** A null name selects the default of the note. */
  async function switchInterpreter(pid: string, choice: string | null) {
    const p = cellById(pid);
    if (!p) return;
    if (runs.isLocked(p)) return reportInfo("Wait for the cell to finish before you change its interpreter.");
    const { text } = copy(p);
    const name = choice ?? noteDefaultName(text, defaultGroup() ?? "");
    const next = withInterpreter(text, name);
    if (next === text) return;
    const handle = editor(pid);
    if (!handle) return edits.editText(pid, next);
    const { to, insert } = interpreterChange(text, name);
    const cursor = Math.max(codeStart(next), (handle.cursor() ?? 0) - to + insert.length);
    if (!await handle.select(0, to, text, insert)) return reportInfo("The cell changed. Choose the interpreter again.");
    await handle.select(cursor, cursor, next);
    await handle.flush();
  }

  function changeDefaultInterpreter(group: string) {
    const blocked = defaultChangeBlock();
    const live = session();
    if (!live || blocked) return reportInfo(blocked ?? LIVE_CLOSED);
    interpreters.changeDefault(live, group);
  }

  return { menu, close: () => setMenu(undefined), loading, open: openInterpreterMenu, restart: restartCellInterpreter };
}
