import { createEffect, createSignal, on, Show, type JSX } from "solid-js";
import { DEFAULT_OUTPUT_HEIGHT } from "../../../zeppelin/cellConfig";
import type { ZeppelinMsg } from "../../../zeppelin/types";
import ResizeHandle from "../ResizeHandle";

const MIN_OUTPUT_HEIGHT = 80;
const MAX_OUTPUT_HEIGHT = 4000;
const HEIGHT_KEY_STEP = 20;
const END_TOLERANCE = 8;

/** The frame of one output. The user can change its height, and a text follows its newest line. */
export default function OutputBox(props: {
  label: string; output: ZeppelinMsg; resizable: boolean; height?: number; setHeight: (height: number) => void;
  children: (isAtEnd: () => boolean) => JSX.Element;
}) {
  let box!: HTMLDivElement;
  const [preview, setPreview] = createSignal<number>();
  const height = () => props.resizable ? preview() ?? props.height : undefined;
  const isText = () => (props.output.type ?? "TEXT") === "TEXT";
  let isAtEnd = true;
  createEffect(on(() => props.output.data, () => {
    if (isText() && isAtEnd) box.scrollTop = box.scrollHeight;
  }, { defer: true }));
  return <>
    <div ref={box} class="output-box" classList={{ text: isText(), sized: height() !== undefined }}
      onScroll={() => { isAtEnd = box.scrollHeight - box.clientHeight - box.scrollTop <= END_TOLERANCE; }}
      style={{ height: height() === undefined ? undefined : `${height()}px` }}>
      {props.children(() => isAtEnd)}
    </div>
    <Show when={props.resizable}>
      <ResizeHandle orientation="horizontal" label={props.label}
        value={height() ?? DEFAULT_OUTPUT_HEIGHT} valueText={height() === undefined ? "Automatic" : undefined}
        min={MIN_OUTPUT_HEIGHT} max={MAX_OUTPUT_HEIGHT} step={HEIGHT_KEY_STEP}
        measure={() => ({ value: box.getBoundingClientRect().height, pxPerUnit: 1 })}
        preview={setPreview}
        // Zeppelin uses the default height for "no choice", so a chosen height must be different.
        save={chosen => props.setHeight(chosen === DEFAULT_OUTPUT_HEIGHT ? chosen + 1 : chosen)}
        onReset={() => props.setHeight(DEFAULT_OUTPUT_HEIGHT)} />
    </Show>
  </>;
}
