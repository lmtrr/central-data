import { createEffect } from "solid-js";

/** Forgets a selected row that a loaded list does not have. If the row comes back, its pane must not open by itself. */
export function forgetMissingRow(options: {
  list: () => unknown;
  selectedId: () => unknown;
  row: () => unknown;
  clear: () => void;
}): void {
  createEffect(() => {
    if (options.list() && options.selectedId() !== null && !options.row()) options.clear();
  });
}
