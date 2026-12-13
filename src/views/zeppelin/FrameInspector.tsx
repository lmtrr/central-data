import { createMemo, createSignal, For, Show } from "solid-js";
import { parseInterpreter } from "../../zeppelin/helpers";
import type { ZeppelinParagraph } from "../../zeppelin/types";

const actions = ["Schema", "Preview", "Statistics", "Plan"] as const;
type Action = typeof actions[number];
const PREVIEW_ROWS = 20;

function statement(name: string, python: boolean, action: Action) {
  switch (action) {
    case "Schema": return `${name}.printSchema()`;
    case "Preview": return `z.show(${name}.limit(${PREVIEW_ROWS}))`;
    case "Statistics": return `z.show(${name}.describe())`;
    case "Plan": return `${name}.explain(${python ? "True" : "true"})`;
  }
}

export default function FrameInspector(props: {
  cells: ZeppelinParagraph[];
  interpreter?: string | null;
  busy: boolean;
  run: (text: string) => void;
}) {
  const [python, setPython] = createSignal(true);
  const [name, setName] = createSignal("");
  const [action, setAction] = createSignal<Action>("Schema");
  const names = createMemo(() => {
    const found = new Set<string>();
    for (const cell of props.cells) {
      const kind = parseInterpreter(cell.text) ?? props.interpreter;
      const allowed = python() ? ["spark.pyspark", "pyspark"] : ["spark", "spark.spark"];
      if (!kind || !allowed.includes(kind)) continue;
      const pattern = python() ? /^([A-Za-z_]\w*)\s*=(?!=)/gm : /^(?:val|var)\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=/gm;
      for (const match of (cell.text ?? "").matchAll(pattern)) found.add(match[1]);
    }
    return [...found].sort();
  });
  const code = () => /^[A-Za-z_]\w*$/.test(name())
    ? `${python() ? "%spark.pyspark" : "%spark"}\n${statement(name(), python(), action())}` : "";
  return <>
    <div class="note-nav-controls">
      <select aria-label="DataFrame language" onChange={e => { setPython(e.currentTarget.value === "PySpark"); setName(""); }}>
        <option>PySpark</option>
        <option>Scala</option>
      </select>
      <select aria-label="Saved assignments" value={names().includes(name()) ? name() : ""} onChange={e => setName(e.currentTarget.value)}>
        <option value="">Names from finished cells</option>
        <For each={names()}>{n => <option>{n}</option>}</For>
      </select>
      <input aria-label="DataFrame name" placeholder="DataFrame name" value={name()} onInput={e => setName(e.currentTarget.value.trim())} />
      <div class="segmented"><For each={actions}>{mode =>
        <button classList={{ active: action() === mode }} onClick={() => setAction(mode)}>{mode}</button>
      }</For></div>
    </div>
    <div class="note-nav-controls">
      <Show when={code()} fallback={<span>Enter a variable name, not an expression.</span>}>
        <code>{code()}</code>
        <Show when={action() === "Statistics"}><strong>Statistics can scan the full dataset.</strong></Show>
        <button disabled={props.busy} onClick={() => props.run(code())}>Add and run</button>
      </Show>
    </div>
  </>;
}
