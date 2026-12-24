import { createMemo, For, Show } from "solid-js";
import { diffLines } from "diff";

const DIFF_TIMEOUT_MS = 100;

function splitLines(text: string) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export default function TextDiff(props: { before: string; after: string }) {
  const changes = createMemo(() => diffLines(props.before, props.after, { ignoreNewlineAtEof: true, timeout: DIFF_TIMEOUT_MS }));
  return (
    <Show when={changes()} fallback={<><span>The comparison timed out. This is the new text:</span><span>{props.after}</span></>}>{parts =>
      <For each={parts()}>{part =>
        <For each={splitLines(part.value)}>{line => {
          if (part.removed) return <del>- {line}</del>;
          if (part.added) return <ins>+ {line}</ins>;
          return <span>{"  "}{line}</span>;
        }}</For>
      }</For>
    }</Show>
  );
}
