import { createSignal } from "solid-js";
import { isCollapsed } from "../../zeppelin/cellConfig";
import { isExecuting } from "../../zeppelin/runState";
import type { ZeppelinParagraph, ZeppelinParagraphConfig } from "../../zeppelin/types";
import type { createCellConfigs } from "./cellConfigs";
import type { Notebook } from "./notebook";

type HiddenPart = "code" | "result";
const HIDE_SETTINGS = { code: "editorHide", result: "tableHide" } as const;

/** The cells and the parts of cells that the notebook does not show. */
export function createCellVisibility(notebook: Notebook, configs: () => ReturnType<typeof createCellConfigs>) {
  const { ids, cell: cellById } = notebook;
  // The choices in this tab. Without a choice, the settings of the note apply.
  const [hidden, setHidden] = createSignal<Record<string, Partial<Record<HiddenPart, boolean>>>>({});

  const collapse = (collapsed: boolean) =>
    (config: ZeppelinParagraphConfig) => ({ ...config, editorHide: collapsed, tableHide: collapsed });

  function setCollapsed(p: ZeppelinParagraph, collapsed: boolean) {
    configs().change([p.id], collapse(collapsed));
  }

  const isHidden = (p: ZeppelinParagraph, part: HiddenPart) =>
    hidden()[p.id]?.[part] ?? p.config?.[HIDE_SETTINGS[part]] === true;

  const isEmptyCell = (p: ZeppelinParagraph) =>
    isHidden(p, "code") && (isHidden(p, "result") || !p.results?.msg?.length) && !isExecuting(p.status);

  function hideInTab(pids: string[], part: HiddenPart, hide: boolean) {
    setHidden(all => ({ ...all, ...Object.fromEntries(pids.map(pid => [pid, { ...all[pid], [part]: hide }])) }));
  }

  /** The note keeps its setting. */
  function showCode(pid: string) {
    const p = cellById(pid);
    if (p && isHidden(p, "code")) hideInTab([pid], "code", false);
  }

  function hideInNote(p: ZeppelinParagraph, part: HiddenPart, hide: boolean) {
    hideInTab([p.id], part, hide);
    const setting = HIDE_SETTINGS[part];
    const changed = { ...p.config, [setting]: hide };
    // A cell with the two settings is collapsed, and then its form fields are not visible.
    if ((p.config?.[setting] === true) === hide || isCollapsed(changed)) return;
    configs().change([p.id], config => ({ ...config, [setting]: hide }));
  }

  function collapseAll(collapsed: boolean) {
    configs().change(ids(), collapse(collapsed));
  }

  /** The cell shows its code editor. */
  const isOpen = (p: ZeppelinParagraph) => !isCollapsed(p.config ?? undefined) && !isHidden(p, "code");

  return { isHidden, isEmptyCell, isOpen, hideInTab, hideInNote, showCode, setCollapsed, collapseAll };
}
