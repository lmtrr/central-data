import { createEffect, For, on, type JSX } from "solid-js";

interface TabsProps<T extends string> {
  tabs: readonly T[];
  active: T;
  onSelect: (tab: T) => void;
  badge?: (tab: T) => JSX.Element;
}

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

export default function Tabs<T extends string>(props: TabsProps<T>) {
  let list: HTMLDivElement | undefined;
  createEffect(on(() => props.active, () => {
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, { defer: true }));

  function onKeyDown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const step = STEPS[event.key];
    if (!step || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    const next = (props.tabs.indexOf(props.active) + step + props.tabs.length) % props.tabs.length;
    props.onSelect(props.tabs[next]);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next].focus();
  }

  return (
    <div ref={list} class="subtabs" role="tablist" onKeyDown={onKeyDown}>
      <For each={props.tabs}>
        {(tab) => (
          <div
            class={`subtab ${props.active === tab ? "active" : ""}`}
            role="tab"
            aria-selected={props.active === tab}
            tabIndex={props.active === tab ? 0 : -1}
            onClick={() => props.onSelect(tab)}
          >
            <span class="subtab-label" data-label={tab}>{tab}</span>
            {props.badge?.(tab)}
          </div>
        )}
      </For>
    </div>
  );
}
