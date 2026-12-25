import { createSignal, onMount } from "solid-js";
import { inWindow } from "./PopupMenu";

const GAP = 4;

interface Options {
  anchor: () => HTMLElement;
  popup: () => HTMLElement;
  /** The edge of the popup that lines up with the same edge of the anchor. */
  edge: "left" | "right";
}

/** The style of a popup below its button. A scroll area does not cut a popup with a fixed position. */
export function createAnchoredStyle({ anchor, popup, edge }: Options) {
  const [position, setPosition] = createSignal({ x: 0, y: 0 });
  onMount(() => {
    const button = anchor().getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = popup();
    const x = edge === "left" ? button.left : button.right - width;
    setPosition({ x: inWindow(x, width, window.innerWidth), y: inWindow(button.bottom + GAP, height, window.innerHeight) });
  });
  return () => ({ position: "fixed" as const, left: `${position().x}px`, top: `${position().y}px` });
}
