import { createSignal } from "solid-js";

function createToggle() {
  const [isOpen, setIsOpen] = createSignal(false);
  return { isOpen, open: () => setIsOpen(true), close: () => setIsOpen(false), toggle: () => setIsOpen(!isOpen()) };
}

/** The panels above the cells, and the settings dialog. */
export const createNotePanels = () => ({
  explorer: createToggle(), activity: createToggle(), templates: createToggle(), runHistory: createToggle(), settings: createToggle(),
});

export type NotePanels = ReturnType<typeof createNotePanels>;
