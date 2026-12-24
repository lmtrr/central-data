import { createMemo, For, Show } from "solid-js";
import { diffLines } from "diff";

const DIFF_TIMEOUT_MS = 100;

function splitLines(text: string) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export default function TextDiff(props: { before: string; after: string }) {
  const changes = createMemo(() => diffLines(props.before, props.after, { ignoreNewlineAtEof: true, stripTrailingCr: true, timeout: DIFF_TIMEOUT_MS }));
  return (
    <>
      <Show when={!changes()}><span>The comparison took too long. These are the two full texts:</span></Show>
      <For each={changes() ?? [{ value: props.before, removed: true, added: false }, { value: props.after, removed: false, added: true }]}>{part =>
        <For each={splitLines(part.value)}>{line => {
          if (part.removed) return <del>- {line}</del>;
          if (part.added) return <ins>+ {line}</ins>;
          return <span>{"  "}{line}</span>;
        }}</For>
      }</For>
    </>
  );
}
