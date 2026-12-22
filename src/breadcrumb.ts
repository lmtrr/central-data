import { createSignal } from "solid-js";
import type { JSX } from "solid-js";
import { state } from "./store";

export interface Crumb {
  label: string;
  // The last part is the current place, so it has no action.
  onSelect?: () => void;
}

type ElementsByTab = Record<string, JSX.Element>;

const [trails, setTrails] = createSignal<Record<string, Crumb[]>>({});
const [actions, setActions] = createSignal<ElementsByTab>({});
const [statuses, setStatuses] = createSignal<ElementsByTab>({});

function withElement(map: ElementsByTab, tabKey: string, element: JSX.Element | null): ElementsByTab {
  const next = { ...map };
  if (element == null) delete next[tabKey];
  else next[tabKey] = element;
  return next;
}

export function registerBreadcrumb(tabKey: string, trail: Crumb[]): void {
  setTrails((m) => ({ ...m, [tabKey]: trail }));
}

export function registerHeaderActions(tabKey: string, actions: JSX.Element | null): void {
  setActions((m) => withElement(m, tabKey, actions));
}

/** Makes a trail for a folder path. Each folder above the current one opens on a click. */
export function folderTrail(root: string, folders: string[], open: (folders: string[]) => void): Crumb[] {
  return [root, ...folders].map((label, depth) => ({
    // S3 keys can have two slashes in a row, and then a folder has an empty name.
    label: label || "(no name)",
    onSelect: depth === folders.length ? undefined : () => open(folders.slice(0, depth)),
  }));
}

// The status bar shows the status of the active tab.
export function registerTabStatus(tabKey: string, status: JSX.Element | null): void {
  setStatuses((m) => withElement(m, tabKey, status));
}

export function unregisterHeaderChrome(tabKey: string): void {
  registerBreadcrumb(tabKey, []);
  registerHeaderActions(tabKey, null);
  registerTabStatus(tabKey, null);
}

export function breadcrumbTrail(): Crumb[] {
  return trails()[state.activeTab ?? ""] ?? [];
}

export function headerActions(): JSX.Element {
  return actions()[state.activeTab ?? ""] ?? null;
}

export function tabStatus(): JSX.Element {
  return statuses()[state.activeTab ?? ""] ?? null;
}
