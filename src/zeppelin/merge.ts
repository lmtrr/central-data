import { diffLines } from "diff";

type Edit = { from: number; to: number; text: string };
const DIFF_MS = 50;

function edits(base: string, next: string) {
  const changes = diffLines(base, next, { timeout: DIFF_MS });
  if (!changes) return;
  const result: Edit[] = [];
  let offset = 0;
  for (const part of changes) {
    if (part.added || part.removed) {
      let edit = result.at(-1);
      if (!edit || edit.to !== offset) {
        edit = { from: offset, to: offset, text: "" };
        result.push(edit);
      }
      if (part.removed) edit.to += part.value.length;
      else edit.text += part.value;
    }
    if (!part.added) offset += part.value.length;
  }
  return result;
}

export function mergeLines(base: string, local: string, remote: string) {
  if (local === base || local === remote) return remote;
  if (remote === base) return local;
  const left = edits(base, local);
  const right = edits(base, remote);
  if (!left || !right) return;
  const output: string[] = [];
  let offset = 0;
  let previous: Edit | undefined;
  for (const edit of [...left, ...right].sort((a, b) => a.from - b.from)) {
    if (previous && previous.from === edit.from && previous.to === edit.to && previous.text === edit.text) continue;
    if (edit.from < offset || previous?.from === edit.from) return;
    // Only the last line of a text has no line break, but the other side can have more lines after it.
    if (edit.text && previous?.text && !previous.text.endsWith("\n")) output.push("\n");
    output.push(base.slice(offset, edit.from), edit.text);
    offset = edit.to;
    previous = edit;
  }
  return output.join("") + base.slice(offset);
}
