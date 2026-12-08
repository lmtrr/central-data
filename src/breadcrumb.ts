import { createSignal } from "solid-js";
import type { JSX } from "solid-js";
import { state } from "./store";

const [trails, setTrails] = createSignal<Record<string, string[]>>({});
const [actions, setActions] = createSignal<Record<string, JSX.Element>>({});

export function registerBreadcrumb(tabKey: string, trail: string[]): void {
  setTrails((m) => ({ ...m, [tabKey]: trail }));
}

export function registerHeaderActions(tabKey: string, actions: JSX.Element | null): void {
  setActions((m) => {
    const next = { ...m };
    if (actions == null) delete next[tabKey];
    else next[tabKey] = actions;
    return next;
  });
}

export function unregisterHeaderChrome(tabKey: string): void {
  registerBreadcrumb(tabKey, []);
  registerHeaderActions(tabKey, null);
}

export function breadcrumbTrail(): string[] {
  return trails()[state.activeTab ?? ""] ?? [];
}

export function headerActions(): JSX.Element {
  return actions()[state.activeTab ?? ""] ?? null;
}
