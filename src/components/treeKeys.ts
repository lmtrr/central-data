const FOCUSABLE_ROW = ".tree-item[tabindex]";

const rowsOf = (tree?: Element | null) => Array.from(tree?.querySelectorAll<HTMLElement>(FOCUSABLE_ROW) ?? []);
const depthOf = (row: HTMLElement) => Number(row.dataset.depth ?? 0);

export function focusFirstRow(tree?: Element): void {
  rowsOf(tree)[0]?.focus();
}

function focusNeighbor(row: HTMLElement, step: 1 | -1): void {
  const rows = rowsOf(row.closest(".tree"));
  rows[rows.indexOf(row) + step]?.focus();
}

function focusParent(row: HTMLElement): void {
  const rows = rowsOf(row.closest(".tree"));
  const above = rows.slice(0, rows.indexOf(row)).reverse();
  above.find((r) => depthOf(r) < depthOf(row))?.focus();
}

// The result is false when the row has no content, is in that state already, or stays open for the filter.
function setRowOpen(row: HTMLElement, open: boolean): boolean {
  const state = row.getAttribute("aria-expanded");
  if (state === null || state === String(open)) return false;
  row.querySelector<HTMLElement>(".tree-chev")?.click();
  return row.getAttribute("aria-expanded") === String(open);
}

/** Does the action of a key that all trees share. The result is false when the key has no action. */
export function moveInTree(e: KeyboardEvent, row: HTMLElement): boolean {
  if (e.metaKey || e.ctrlKey) return false;
  switch (e.key) {
    case "ArrowDown": focusNeighbor(row, 1); return true;
    case "ArrowUp": focusNeighbor(row, -1); return true;
    case "ArrowRight": if (!setRowOpen(row, true)) focusNeighbor(row, 1); return true;
    case "ArrowLeft": if (!setRowOpen(row, false)) focusParent(row); return true;
    case "Enter": row.click(); return true;
    default: return false;
  }
}

export function treeKeyHandler(action: (e: KeyboardEvent, row: HTMLElement) => boolean) {
  return (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, button")) return;
    const row = target.closest<HTMLElement>(".tree-item");
    if (row && action(e, row)) e.preventDefault();
  };
}
