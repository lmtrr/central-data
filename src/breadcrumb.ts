import { createSignal } from "solid-js";
import type { JSX } from "solid-js";
import { state } from "./store";

type ElementsByTab = Record<string, JSX.Element>;

const [trails, setTrails] = createSignal<Record<string, string[]>>({});
const [actions, setActions] = createSignal<ElementsByTab>({});
const [statuses, setStatuses] = createSignal<ElementsByTab>({});

function withElement(map: ElementsByTab, tabKey: string, element: JSX.Element | null): ElementsByTab {
  const next = { ...map };
  if (element == null) delete next[tabKey];
  else next[tabKey] = element;
  return next;
}

export function registerBreadcrumb(tabKey: string, trail: string[]): void {
  setTrails((m) => ({ ...m, [tabKey]: trail }));
}

export function registerHeaderActions(tabKey: string, actions: JSX.Element | null): void {
  setActions((m) => withElement(m, tabKey, actions));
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

export function breadcrumbTrail(): string[] {
  return trails()[state.activeTab ?? ""] ?? [];
}

export function headerActions(): JSX.Element {
  return actions()[state.activeTab ?? ""] ?? null;
}

export function tabStatus(): JSX.Element {
  return statuses()[state.activeTab ?? ""] ?? null;
}
