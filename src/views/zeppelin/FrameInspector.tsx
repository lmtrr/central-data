import { createMemo, createSignal, For, Show } from "solid-js";
import { sparkLanguage, writtenInterpreter, type ResultInterpreter } from "../../zeppelin/interpreters";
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
  interpreter?: ResultInterpreter;
  busy: boolean;
  run: (text: string) => void;
}) {
  const [python, setPython] = createSignal(true);
  const [name, setName] = createSignal("");
  const [action, setAction] = createSignal<Action>("Schema");
  const sources = createMemo(() => {
    const language = python() ? "python" : "scala";
    return props.cells.flatMap(cell => {
      const interpreter = (props.interpreter ?? writtenInterpreter)(cell);
      return interpreter && sparkLanguage(interpreter) === language ? [{ cell, interpreter }] : [];
    });
  });
  const assignments = createMemo(() => {
    const found = new Map<string, { path: string[]; interpreter: string }>();
    for (const { cell, interpreter } of sources()) {
      const pattern = python() ? /^([A-Za-z_]\w*)\s*=(?!=)/gm : /^(?:val|var)\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=/gm;
      const code = cell.text ?? "";
      for (const match of code.matchAll(pattern)) {
        const rhs = code.slice(match.index + match[0].length).split("\n", 1)[0].trim();
        const parent = rhs.match(/^(\w+)\.(\w+)\(/);
        const source = parent && found.get(parent[1]);
        const upstream = parent && source?.interpreter === interpreter ? [...source.path, parent[2]] : undefined;
        const origin = rhs.match(/^spark\.(?:read\.)?table\(["']([\w.]+)["']\)/)?.[1];
        const path = upstream ?? (origin ? [origin] : []);
        found.set(match[1], { path: [...path.slice(-20), match[1]], interpreter });
      }
    }
    return found;
  });
  const names = createMemo(() => [...assignments().keys()].sort());
  const path = () => assignments().get(name())?.path ?? [];
  const interpreter = () => assignments().get(name())?.interpreter ?? sources().at(-1)?.interpreter ??
    (python() ? "spark.pyspark" : "spark");
  const code = () => /^[A-Za-z_]\w*$/.test(name())
    ? `%${interpreter()}\n${statement(name(), python(), action())}` : "";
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
    <Show when={path().length > 1}>
      <div class="spark-summary">Inferred path: <code>{path().join(" -> ")}</code></div>
    </Show>
    <div class="note-nav-controls">
      <Show when={code()} fallback={<span>Enter a variable name, not an expression.</span>}>
        <code>{code()}</code>
        <Show when={action() === "Statistics"}><strong>Statistics can scan the full dataset.</strong></Show>
        <button disabled={props.busy} onClick={() => props.run(code())}>Add and run</button>
      </Show>
    </div>
  </>;
}
