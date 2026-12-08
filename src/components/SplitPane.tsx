import { JSX, createSignal } from "solid-js";
import { setSetting, setting } from "../store";

interface SplitPaneProps {
  direction: "horizontal" | "vertical";
  first: JSX.Element;
  second: JSX.Element;
  persistKey?: string;
  defaultRatio?: number;
  minPx?: number;
}

export default function SplitPane(props: SplitPaneProps) {
  const vertical = () => props.direction === "vertical";
  const key = () => (props.persistKey ? `split:${props.persistKey}` : null);
  const [ratio, setRatio] = createSignal(
    key() ? setting(key()!, props.defaultRatio ?? 0.5) : (props.defaultRatio ?? 0.5),
  );
  const [dragging, setDragging] = createSignal(false);
  let container: HTMLDivElement | undefined;

  function onPointerDown(e: PointerEvent) {
    if (!container) return;
    e.preventDefault();
    setDragging(true);
    const rect = container.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const pos = vertical() ? ev.clientY - rect.top : ev.clientX - rect.left;
      const size = vertical() ? rect.height : rect.width;
      const next = Math.min(0.9, Math.max(0.1, pos / size));
      setRatio(next);
    };
    const up = () => {
      setDragging(false);
      if (key()) setSetting(key()!, ratio());
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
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
      <div style={{ flex: `${ratio()} 1 0`, "min-height": 0, "min-width": props.minPx ? `${props.minPx}px` : 0, display: "flex", "flex-direction": "column", overflow: "hidden" }}>
        {props.first}
      </div>
      <div
        class={`splitter ${vertical() ? "h" : "v"} ${dragging() ? "dragging" : ""}`}
        onPointerDown={onPointerDown}
      />
      <div style={{ flex: `${1 - ratio()} 1 0`, "min-height": 0, "min-width": props.minPx ? `${props.minPx}px` : 0, display: "flex", "flex-direction": "column", overflow: "hidden" }}>
        {props.second}
      </div>
    </div>
  );
}
