import { createMemo, For } from "solid-js";
import { planChecks } from "../../../zeppelin/catalog";

export default function PlanTree(props: { text: string }) {
  const nodes = createMemo(() => {
    const lines = props.text.split("\n");
    const details = lines.findIndex(line => /^\s*\(\d+\)\s/.test(line));
    return lines.slice(0, details < 0 ? lines.length : details).flatMap(line => {
      const match = /^([ :|+-]*)(?:\*\s*)?([A-Za-z].*)$/.exec(line);
      return match ? [{ depth: Math.floor(match[1].length / 3), label: match[2] }] : [];
    });
  });
  return <>
    <For each={planChecks(props.text)}>{check => <div>{check}</div>}</For>
    <ol class="plan-tree" aria-label="Physical plan"><For each={nodes()}>{node =>
      <li style={{ "margin-left": `${node.depth * 18}px` }}><code>{node.label}</code></li>
    }</For></ol>
    <details><summary>Full plan</summary><pre>{props.text}</pre></details>
  </>;
}
