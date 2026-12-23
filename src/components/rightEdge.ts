import { createSignal, onCleanup, onMount } from "solid-js";

// A smaller hidden part has only the cell padding, so it is not a sign of more columns. The column chooser has this width.
const MIN_HIDDEN_PX = 28;

/** Tells if a scroll container has more content to the right of its visible part. */
export function createRightEdge(container: () => HTMLElement | undefined) {
  const [hasMore, setHasMore] = createSignal(false);
  const [height, setHeight] = createSignal(0);

  onMount(() => {
    const element = container();
    if (!element) return;
    const update = () => {
      setHasMore(element.scrollWidth - element.clientWidth - element.scrollLeft > MIN_HIDDEN_PX);
      // clientHeight can be rounded up. A sign that is too high would add a scroll of one pixel.
      setHeight(Math.max(element.clientHeight - 1, 0));
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    onCleanup(() => element.removeEventListener("scroll", update));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const table = element.querySelector("table");
    if (table) observer.observe(table);
    onCleanup(() => observer.disconnect());
  });

  return { hasMore, height };
}
