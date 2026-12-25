import { createEffect, createSignal, on } from "solid-js";
import { setSetting, setting, state, TREE_EXPANDED_KEY } from "../../store";
import { treeIndent } from "../../tree";

export type TreeState = ReturnType<typeof createTreeState>;

export const indentStyle = (depth: number) =>
  (depth === 0 ? undefined : { "padding-left": `calc(${treeIndent(depth)}px + var(--s-2))` });

/** The selected row and the open rows of the trees in the side bar. */
export function createTreeState() {
  const [selected, setSelected] = createSignal<string | null>(null);
  const expanded = () => setting<Record<string, boolean>>(TREE_EXPANDED_KEY, {});

  // The row of the open tab has its own highlight. A second one from an earlier click looks the same.
  createEffect(on(() => state.activeTab, () => {
    if (!document.activeElement?.closest(".tree-item")) setSelected(null);
  }, { defer: true }));

  const setAllOpen = (entries: Record<string, boolean>) => setSetting(TREE_EXPANDED_KEY, { ...expanded(), ...entries });

  function click(e: MouseEvent, key: string, open: () => void) {
    const isSecondOfDoubleClick = e.detail > 1;
    if (isSecondOfDoubleClick) return;
    setSelected(key);
    open();
  }

  return {
    select: (key: string) => setSelected(key),
    isSelected: (key: string) => selected() === key,
    rowClass: (key: string) => `tree-item ${selected() === key ? "selected" : ""}`,
    /** The saved state of a row. It is undefined before the first change. */
    isOpen: (key: string): boolean | undefined => expanded()[key],
    setOpen: (key: string, open: boolean) => setAllOpen({ [key]: open }),
    setAllOpen,
    click,
  };
}
