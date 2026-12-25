import { createSignal, createUniqueId, For, onCleanup, onMount, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";

import ChevronRight from "lucide-solid/icons/chevron-right";

const ICON_SIZE = 14;
const ARROW_SIZE = 12;
const WINDOW_MARGIN = 4;
// A submenu overlaps its parent a little, and its first item lines up with the parent item.
const SUBMENU_OVERLAP = 2;
const MENU_PADDING = 4;
// The time to cross other rows on the way to an open submenu.
const SUBMENU_WAIT_MS = 300;
// A slow diagonal movement has single steps that are only vertical, so the direction needs an older position.
const DIRECTION_TIME_MS = 100;

/** The position nearest to [start] at which a menu of this size is in the window. */
export const inWindow = (start: number, size: number, windowSize: number) =>
  Math.max(WINDOW_MARGIN, Math.min(start, windowSize - size - WINDOW_MARGIN));

interface Props {
  items: MenuItem[];
  onClose: () => void;
  x: number;
  y: number;
  // For a submenu: the left edge of the parent, and the action that returns to the parent.
  parentLeft?: number;
  onBack?: () => void;
}

interface PointerPosition { x: number; time: number }
interface OpenSubmenu { index: number; x: number; y: number; parentLeft: number }

export interface MenuItem {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  checked?: boolean;
  separator?: boolean;
  accelerator?: string;
  icon?: Component<{ size?: number }>;
  danger?: boolean;
  submenu?: MenuItem[];
}

export function formatAccelerator(accel: string): string {
  return accel.split("+").map((part) => {
    switch (part) {
      case "CmdOrCtrl": case "Cmd": case "Command": return "⌘";
      case "Ctrl": case "Control": return "⌃";
      case "Alt": case "Option": return "⌥";
      case "Shift": return "⇧";
      case "Enter": return "↩";
      case "Backspace": return "⌫";
      default: return part.length === 1 ? part.toUpperCase() : part;
    }
  }).join("");
}

export default function PopupMenu(props: Props) {
  let el: HTMLDivElement | undefined;
  const previous = document.activeElement;
  const menuId = createUniqueId();
  const itemId = (index: number) => `${menuId}-${index}`;
  const rows: (HTMLDivElement | undefined)[] = [];
  const [pos, setPos] = createSignal({ x: props.x, y: props.y });
  const [hl, setHl] = createSignal(-1);
  const [submenu, setSubmenu] = createSignal<OpenSubmenu | null>(null);
  let pointerPath: PointerPosition[] = [];
  let wait: ReturnType<typeof setTimeout> | undefined;

  function outside(e: MouseEvent) {
    if (!(e.target as HTMLElement).closest(".popup")) props.onClose();
  }

  function clamp() {
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const overflowsRight = props.x + w > window.innerWidth - WINDOW_MARGIN;
    // A submenu that does not fit on the right opens on the left of its parent.
    const x = overflowsRight && props.parentLeft !== undefined ? props.parentLeft - w + SUBMENU_OVERLAP : props.x;
    setPos({
      x: inWindow(x, w, window.innerWidth),
      y: inWindow(props.y, h, window.innerHeight),
    });
  }

  const actionable = () => props.items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => !item.separator && !item.disabled);

  function move(dir: 1 | -1) {
    const list = actionable();
    if (list.length === 0) return;
    const cur = list.findIndex(({ i }) => i === hl());
    const next = cur < 0 ? (dir === 1 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length;
    setHl(list[next].i);
    rows[list[next].i]?.scrollIntoView?.({ block: "nearest" });
  }

  function openSubmenu(index: number) {
    const row = rows[index]?.getBoundingClientRect();
    const menu = el?.getBoundingClientRect();
    if (!row || !menu) return;
    setSubmenu({ index, x: menu.right - SUBMENU_OVERLAP, y: row.top - MENU_PADDING, parentLeft: menu.left });
  }

  function cancelWait() {
    clearTimeout(wait);
  }

  function selectRow(index: number) {
    setHl(index);
    if (props.items[index]?.submenu) openSubmenu(index);
    else setSubmenu(null);
  }

  /** Keeps the positions of the last moments, and one older position: the place where the pointer was before them. */
  function removeOldPositions() {
    const start = performance.now() - DIRECTION_TIME_MS;
    while (pointerPath.length > 1 && pointerPath[1].time <= start) pointerPath.shift();
  }

  function trackPointer(x: number) {
    pointerPath.push({ x, time: performance.now() });
    removeOldPositions();
  }

  function movesToSubmenu(clientX: number) {
    // The open submenu is the next sibling of this menu.
    const child = el?.nextElementSibling;
    removeOldPositions();
    if (!el || !child || !submenu() || pointerPath.length === 0) return false;
    const startX = pointerPath[0].x;
    const onRight = child.getBoundingClientRect().left > el.getBoundingClientRect().left;
    return onRight ? clientX > startX : clientX < startX;
  }

  function enterRow(index: number, clientX: number) {
    cancelWait();
    if (props.items[index]?.disabled) return;
    if (submenu()?.index !== index && movesToSubmenu(clientX)) {
      wait = setTimeout(() => selectRow(index), SUBMENU_WAIT_MS);
      return;
    }
    selectRow(index);
  }

  function leaveMenu() {
    cancelWait();
    pointerPath = [];
  }

  function activate(index: number) {
    cancelWait();
    const item = props.items[index];
    if (!item || item.disabled || item.separator) return;
    if (item.submenu) { selectRow(index); return; }
    props.onClose();
    item.onClick?.();
  }

  function onKey(e: KeyboardEvent) {
    cancelWait();
    // The open submenu handles the keys.
    if (submenu()) return;
    if (e.key === "Escape") { e.preventDefault(); props.onClose(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); move(-1); return; }
    if (e.key === "ArrowLeft" && props.onBack) { e.preventDefault(); props.onBack(); return; }
    if (e.key === "ArrowRight" && props.items[hl()]?.submenu) { e.preventDefault(); openSubmenu(hl()); return; }
    if (e.key === "Enter" && hl() >= 0) { e.preventDefault(); activate(hl()); }
  }

  function close() { props.onClose(); }

  // Not the scroll event: the app also scrolls, for example to a selected row or to a new log line.
  function onWheel(e: WheelEvent) {
    if (!(e.target as Element).closest(".popup")) close();
  }

  onMount(() => {
    clamp();
    el?.focus();
    // A submenu that the keyboard opened starts on its first item.
    if (props.onBack) move(1);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("wheel", onWheel, { passive: true });
  });
  onCleanup(() => {
    cancelWait();
    window.removeEventListener("mousedown", outside);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("blur", close);
    window.removeEventListener("wheel", onWheel);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  });

  return (
    <>
      <div
        class="popup"
        role="menu"
        aria-activedescendant={hl() >= 0 ? itemId(hl()) : undefined}
        ref={el}
        tabIndex={-1}
        // mouseenter comes before the mousemove at the same position.
        onMouseMove={(e) => trackPointer(e.clientX)}
        onMouseLeave={leaveMenu}
        // The app shows its general menu for a right-click that nothing handles.
        onContextMenu={(e) => e.preventDefault()}
        style={{ position: "fixed", left: `${pos().x}px`, top: `${pos().y}px` }}
      >
        <For each={props.items}>
          {(item, i) => (
            <Show
              when={!item.separator}
              fallback={<div class="sep" role="separator" />}
            >
              <div
                ref={(row) => { rows[i()] = row; }}
                id={itemId(i())}
                role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={item.checked}
                aria-disabled={item.disabled}
                title={item.title}
                aria-haspopup={item.submenu ? "menu" : undefined}
                aria-expanded={item.submenu ? submenu()?.index === i() : undefined}
                class={`item ${item.disabled ? "disabled" : ""} ${item.danger ? "danger" : ""} ${hl() === i() || submenu()?.index === i() ? "hl" : ""}`}
                onClick={() => activate(i())}
                onMouseEnter={(e) => enterRow(i(), e.clientX)}
              >
                <span class="mi-icon">
                  <Show
                    when={item.checked !== undefined}
                    fallback={item.icon && <Dynamic component={item.icon} size={ICON_SIZE} />}
                  >
                    <input type="checkbox" checked={item.checked} readOnly tabIndex={-1} aria-hidden="true" />
                  </Show>
                </span>
                {item.label}
                <Show when={item.accelerator}>
                  {(a) => <span class="kbd">{formatAccelerator(a())}</span>}
                </Show>
                <Show when={item.submenu}>
                  <span class="mi-arrow"><ChevronRight size={ARROW_SIZE} /></span>
                </Show>
              </div>
            </Show>
          )}
        </For>
      </div>
      <Show when={submenu()} keyed>
        {(open) => (
          <PopupMenu
            items={props.items[open.index].submenu ?? []}
            x={open.x}
            y={open.y}
            parentLeft={open.parentLeft}
            onClose={props.onClose}
            onBack={() => setSubmenu(null)}
          />
        )}
      </Show>
    </>
  );
}
