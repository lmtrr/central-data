// Mirrors tauri-2.13.0 src/window/scripts/drag.js `isDragRegion` /
// `isClickableElement`, for tests. Keep in sync with that file:
// ~/.cargo/registry/src/*/tauri-2.13.0/src/window/scripts/drag.js

const TAURI_DRAG_REGION_ATTR = "data-tauri-drag-region";

const CLICKABLE_TAGS = new Set([
  "A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY",
]);

const INTERACTIVE_ROLES = new Set([
  "button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option",
]);

function isClickableElement(el: HTMLElement): boolean {
  return (
    CLICKABLE_TAGS.has(el.tagName)
    || (el.hasAttribute("contenteditable") && el.getAttribute("contenteditable") !== "false")
    || (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1")
    || INTERACTIVE_ROLES.has(el.getAttribute("role") ?? "")
  );
}

export function isDragRegion(target: Element): boolean {
  for (let el: Element | null = target; el; el = el.parentElement) {
    const attr = el.getAttribute(TAURI_DRAG_REGION_ATTR);
    if (isClickableElement(el as HTMLElement) && attr === null) return false;
    if (attr === null) continue;
    if (attr === "false") return false;
    if (attr === "deep") return true;
    if (attr === "" || attr === "true") return el === target;
  }
  return false;
}
