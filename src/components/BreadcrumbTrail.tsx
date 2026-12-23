import { For, Show } from "solid-js";
import { breadcrumbTrail } from "../breadcrumb";

export default function BreadcrumbTrail() {
  return (
    <For each={breadcrumbTrail()}>
      {(part) => (
        <span class="crumb muted">
          <span>›</span>
          <Show when={part.onSelect} fallback={part.label}>
            <button class="crumb-link" onClick={() => part.onSelect?.()}>{part.label}</button>
          </Show>
        </span>
      )}
    </For>
  );
}
