import { createComputed, createContext, createSignal, Show, untrack, useContext, type JSX } from "solid-js";
import { setSetting, setting } from "../store";

interface SplitPaneProps {
  direction: "horizontal" | "vertical";
  first: JSX.Element;
  second: JSX.Element;
  /** False hides the second pane, and the first pane uses all the space. */
  open?: boolean;
  /** Clears the selection that opened the second pane. */
  onClose?: () => void;
  persistKey?: string;
  defaultRatio?: number;
  minPx?: number;
}

const DEFAULT_RATIO = 0.5;
const MIN_RATIO = 0.1;
const MAX_RATIO = 0.9;
const KEY_STEP = 0.05;
const KEY_DIRECTIONS: Record<SplitPaneProps["direction"], Record<string, number>> = {
  vertical: { ArrowUp: -1, ArrowDown: 1 },
  horizontal: { ArrowLeft: -1, ArrowRight: 1 },
};

const ClosePaneContext = createContext<() => void>();

/** The action that closes the second pane, for the content of that pane. */
export const useClosePane = () => useContext(ClosePaneContext);

const inLimits = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

export default function SplitPane(props: SplitPaneProps) {
  const vertical = () => props.direction === "vertical";
  const key = () => (props.persistKey ? `split:${props.persistKey}` : null);
  const defaultRatio = () => props.defaultRatio ?? DEFAULT_RATIO;
  const [ratio, setRatio] = createSignal(key() ? setting(key()!, defaultRatio()) : defaultRatio());
  const [dragging, setDragging] = createSignal(false);
  let container: HTMLDivElement | undefined;
  let firstPane: HTMLDivElement | undefined;
  let secondPane: HTMLDivElement | undefined;
  const isOpen = () => props.open !== false;

  const close = () => props.onClose?.();

  // A computation runs before the page removes the pane. After that, the browser does not know which pane had the focus.
  createComputed(() => {
    if (isOpen() || !secondPane?.contains(document.activeElement)) return;
    untrack(() => firstPane?.querySelector("table")?.focus({ preventScroll: true }));
  });

  function closeWithEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || !props.onClose || !isOpen()) return;
    // A popup or a field in the first pane uses Escape for itself.
    if (!(e.target instanceof HTMLTableElement)) return;
    e.preventDefault();
    close();
  }

  function save(next: number) {
    setRatio(next);
    if (key()) setSetting(key()!, next);
  }

  function onKeyDown(e: KeyboardEvent) {
    const direction = KEY_DIRECTIONS[props.direction][e.key];
    if (!direction || e.metaKey || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    save(inLimits(ratio() + direction * KEY_STEP));
  }

  function onPointerDown(e: PointerEvent) {
    if (!container) return;
    e.preventDefault();
    setDragging(true);
    const rect = container.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const pos = vertical() ? ev.clientY - rect.top : ev.clientX - rect.left;
      const size = vertical() ? rect.height : rect.width;
      setRatio(inLimits(pos / size));
    };
    const up = () => {
      setDragging(false);
      save(ratio());
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  return (
    <div
      ref={container}
      style={{
        display: "flex",
        "flex-direction": vertical() ? "column" : "row",
        flex: 1,
        "min-height": 0,
        "min-width": 0,
      }}
    >
      <div ref={firstPane} onKeyDown={closeWithEscape} style={{ flex: `${isOpen() ? ratio() : 1} 1 0`, "min-height": 0, "min-width": props.minPx ? `${props.minPx}px` : 0, display: "flex", "flex-direction": "column", overflow: "hidden" }}>
        {props.first}
      </div>
      <Show when={isOpen()}>
        <div
          class={`splitter ${vertical() ? "h" : "v"} ${dragging() ? "dragging" : ""}`}
          role="separator"
          aria-label="Resize the panes"
          aria-orientation={vertical() ? "horizontal" : "vertical"}
          aria-valuenow={Math.round(ratio() * 100)}
          aria-valuemin={MIN_RATIO * 100}
          aria-valuemax={MAX_RATIO * 100}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onDblClick={() => save(defaultRatio())}
          onKeyDown={onKeyDown}
        />
        <div ref={secondPane} style={{ flex: `${1 - ratio()} 1 0`, "min-height": 0, "min-width": props.minPx ? `${props.minPx}px` : 0, display: "flex", "flex-direction": "column", overflow: "hidden" }}>
          <ClosePaneContext.Provider value={props.onClose && close}>{props.second}</ClosePaneContext.Provider>
        </div>
      </Show>
    </div>
  );
}
