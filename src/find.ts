const FIELD = ["Filter", "Search", "Find"].map((word) => `input[placeholder^="${word}"]:not(:disabled)`).join(", ");
// A panel in a notebook has its own field, so a search does not leave the panel with the focus.
const PANEL = ".note-nav";

const finders = new Map<string, () => void>();

/** Takes the place of the first field of a tab, for a tab that has its own search. */
export function onFindRequest(tabKey: string, find: () => void): () => void {
  finders.set(tabKey, find);
  return () => finders.delete(tabKey);
}

function isVisible(field: HTMLElement): boolean {
  // jsdom does not have this method.
  return field.checkVisibility?.() ?? true;
}

function nearestField(from: Element, scope: Element): HTMLInputElement | undefined {
  for (let place: Element | null = from; place; place = place.parentElement) {
    const field = [...place.querySelectorAll<HTMLInputElement>(FIELD)].find(isVisible);
    if (field || place === scope) return field;
  }
  return undefined;
}

/** Goes to the search field of the tab that is nearest to the focus. Without such a field, goes to the sidebar. */
export function requestFind(tabKey: string | null): void {
  const focused = document.activeElement;
  const panel = focused?.closest(PANEL);
  const finder = tabKey === null ? undefined : finders.get(tabKey);
  if (!panel && finder) return finder();
  const pane = panel ?? document.querySelector(".editor-pane.active");
  const sidebar = document.querySelector(".explorer");
  const start = focused && pane?.contains(focused) ? focused : pane;
  const field = (pane && start && nearestField(start, pane)) ?? (sidebar && nearestField(sidebar, sidebar));
  field?.focus();
  field?.select();
}
