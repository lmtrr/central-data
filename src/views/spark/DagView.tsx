import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import Maximize from "lucide-solid/icons/maximize";
import ZoomIn from "lucide-solid/icons/zoom-in";
import ZoomOut from "lucide-solid/icons/zoom-out";
import { mergeDag, svgSize, type DagResult } from "../../spark/dag";
import { trackLoading } from "../../status";

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;
const FIT_PAD = 16;
const KEY_ZOOM = 1.2;
const PINCH_SPEED = 0.01;
const LEFT_BUTTON = 0;
const DRAG_MIN_PX = 4;

/** WebKit gives this event for a pinch. The scale is relative to the start of the pinch. */
interface GestureEvent extends UIEvent { scale: number; clientX: number; clientY: number }

interface Props {
  dag: DagResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onStageClick?: (stageId: number) => void;
}

export default function DagView(props: Props) {
  const [svgEl, setSvgEl] = createSignal<SVGSVGElement | null>(null);
  const [renderError, setRenderError] = createSignal<string | null>(null);
  const [view, setView] = createSignal({ x: 0, y: 0, scale: 1 });
  const [fitted, setFitted] = createSignal(false);
  let viewport: HTMLDivElement | undefined;
  trackLoading(() => props.loading && !props.dag);
  let dragging = false;
  let dragged = false;
  // The user moved or zoomed the graph, so a resize must not fit it again.
  let adjusted = false;
  let last = { x: 0, y: 0 };

  const dot = createMemo(() => props.dag && mergeDag(props.dag), undefined, {
    // A retry after a failed render gives the same text.
    equals: (a, b) => a === b && !untrack(renderError),
  });

  createEffect(() => {
    const text = dot();
    setRenderError(null);
    if (!text) {
      setSvgEl(null);
      setFitted(false);
      return;
    }
    void (async () => {
      try {
        const { instance } = await import("@viz-js/viz");
        const viz = await instance();
        if (dot() !== text) return;
        const el = viz.renderSVGElement(text);
        for (const p of Array.from(el.querySelectorAll("polygon"))) {
          const fill = (p.getAttribute("fill") ?? "").toLowerCase();
          if (fill === "white" || fill === "#fff" || fill === "#ffffff") p.remove();
        }
        const size = svgSize(el.getAttribute("viewBox"));
        if (size) {
          el.setAttribute("width", String(size.width));
          el.setAttribute("height", String(size.height));
        }
        el.addEventListener("click", (e) => {
          if (dragged) return;
          const g = (e.target as Element).closest("g.cluster");
          const title = g?.querySelector("title")?.textContent ?? "";
          const match = /cluster_stage_(\d+)/.exec(title);
          if (match) props.onStageClick?.(Number(match[1]));
        });
        setSvgEl(el);
        requestAnimationFrame(fit);
      } catch (e) {
        if (dot() === text) setRenderError(String(e));
      }
    })();
  });

  function fit() {
    const el = svgEl();
    if (!el || !viewport) return;
    const size = svgSize(el.getAttribute("viewBox"));
    if (!size) return;
    const rect = viewport.getBoundingClientRect();
    const s = Math.max(
      MIN_ZOOM,
      Math.min((rect.width - FIT_PAD * 2) / size.width, (rect.height - FIT_PAD * 2) / size.height, 1),
    );
    setView({
      x: (rect.width - size.width * s) / 2,
      y: (rect.height - size.height * s) / 2,
      scale: s,
    });
    setFitted(true);
    adjusted = false;
  }

  function adjust(next: { x: number; y: number; scale: number }) {
    adjusted = true;
    setView(next);
  }

  function zoomAt(factor: number, cx: number, cy: number) {
    const v = view();
    const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.scale * factor));
    const k = scale / v.scale;
    adjust({ x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k, scale });
  }

  function zoomAtPointer(factor: number, { clientX, clientY }: { clientX: number; clientY: number }) {
    const rect = viewport!.getBoundingClientRect();
    zoomAt(factor, clientX - rect.left, clientY - rect.top);
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) return zoomAtPointer(Math.exp(-e.deltaY * PINCH_SPEED), e);
    const v = view();
    adjust({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
  }

  let gestureScale = 1;
  function onGestureStart(e: Event) {
    e.preventDefault();
    gestureScale = 1;
  }

  function onGestureChange(event: Event) {
    const e = event as GestureEvent;
    e.preventDefault();
    zoomAtPointer(e.scale / gestureScale, e);
    gestureScale = e.scale;
  }

  function onPointerDown(e: PointerEvent) {
    if (e.button !== LEFT_BUTTON) return;
    dragging = true;
    dragged = false;
    last = { x: e.clientX, y: e.clientY };
    const move = (ev: PointerEvent) => {
      if (!dragging) return;
      dragged ||= Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= DRAG_MIN_PX;
      const v = view();
      adjust({ ...v, x: v.x + ev.clientX - last.x, y: v.y + ev.clientY - last.y });
      last = { x: ev.clientX, y: ev.clientY };
    };
    const up = () => {
      dragging = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || !["=", "+", "-"].includes(e.key)) return;
    // An inactive tab stays mounted with display: none.
    if (!viewport?.clientWidth) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    zoomAt(e.key === "-" ? 1 / KEY_ZOOM : KEY_ZOOM, viewport.clientWidth / 2, viewport.clientHeight / 2);
  }

  onMount(() => {
    viewport?.addEventListener("gesturestart", onGestureStart);
    viewport?.addEventListener("gesturechange", onGestureChange);
    // The capture phase runs before the zoom shortcut of the app.
    window.addEventListener("keydown", onKeyDown, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(([entry]) => {
      // A hidden tab has no width.
      if (entry.contentRect.width && !adjusted) fit();
    });
    if (viewport) observer?.observe(viewport);
    onCleanup(() => observer?.disconnect());
  });
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));

  return (
    <div class="dag-wrap">
      <Show when={props.error ?? renderError()}>
        <div class="error-banner">
          <span class="msg">{props.error ?? renderError()}</span>
          <button onClick={props.onRetry}>Retry</button>
        </div>
      </Show>
      <div class="dag-toolbar">
        <button class="icon-btn" title="Fit" onClick={fit}><Maximize /></button>
        <button class="icon-btn" title="Zoom in (⌘+)" onClick={() => zoomAt(1.25, viewport!.clientWidth / 2, viewport!.clientHeight / 2)}><ZoomIn /></button>
        <button class="icon-btn" title="Zoom out (⌘-)" onClick={() => zoomAt(0.8, viewport!.clientWidth / 2, viewport!.clientHeight / 2)}><ZoomOut /></button>
        <button class="icon-btn" title="100%" onClick={() => adjust({ x: 0, y: 0, scale: 1 })}>
          <span style={{ "font-size": "11px" }}>1:1</span>
        </button>
      </div>
      <div ref={viewport} class="dag-viewport" onWheel={onWheel} onPointerDown={onPointerDown}>
        <Show when={svgEl()}>
          <div
            class="dag-canvas"
            style={{ transform: `translate(${view().x}px, ${view().y}px) scale(${view().scale})` }}
          >
            {svgEl()}
          </div>
        </Show>
        <Show when={fitted() === false && !svgEl() && !props.error && !renderError()}>
          <div class="nothing">Rendering graph…</div>
        </Show>
      </div>
    </div>
  );
}
