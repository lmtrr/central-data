import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js";
import { diffLines } from "diff";
import { confirmDialog } from "../../dialogs";
import { reportError } from "../../status";
import { clearRevisions, revisions } from "../../zeppelin/history";
import type { ZeppelinParagraph } from "../../zeppelin/types";

interface Props {
  note: string;
  cell: ZeppelinParagraph;
  enabled: boolean;
  enable: (enabled: boolean) => void;
  restore: (title: string, text: string) => void;
  close: () => void;
}

export default function CellHistory(props: Props) {
  const [entries, { refetch }] = createResource(() => revisions(props.note, props.cell.id));
  const [index, setIndex] = createSignal(0);
  const [part, setPart] = createSignal("both");
  const current = () => entries()?.[index()];
  const title = () => part() === "code" ? props.cell.title ?? "" : current()?.title ?? "";
  const text = () => part() === "title" ? props.cell.text ?? "" : current()?.text ?? "";
  const changes = createMemo(() => diffLines(props.cell.text ?? "", text(), { timeout: 100 }));
  const same = () => (props.cell.title ?? "") === title() && (props.cell.text ?? "") === text();
  let close!: HTMLButtonElement;
  onMount(() => close.focus());

  async function clear() {
    if (!await confirmDialog({ title: "Delete local revisions for this cell?", confirmLabel: "Delete", danger: true })) return;
    try {
      await clearRevisions(props.note, props.cell.id);
      setIndex(0);
      await refetch();
    } catch (error) { reportError(error); }
  }

  return (
    <div class="modal-overlay" onKeyDown={e => { e.stopPropagation(); if (e.key === "Escape") props.close(); }}>
      <div class="modal cell-history" role="dialog" aria-label="Local history">
        <div class="modal-title">Local history</div>
        <div class="modal-body">
          <label><input type="checkbox" checked={props.enabled} onChange={e => props.enable(e.currentTarget.checked)} />
            Keep the last 20 revisions per cell in this notebook</label>
          <p>Code and titles stay on this device without app encryption. Turning this off keeps existing revisions.</p>
          <Show when={!entries.error} fallback={<p>Local history is unavailable.</p>}>
            <Show when={current()} fallback={<p>{entries.loading ? "Loading..." : "No saved revisions for this cell."}</p>}>
              <select aria-label="Revision" value={index()} onChange={e => setIndex(Number(e.currentTarget.value))}>
                <For each={entries()}>{(entry, i) => <option value={i()}>{new Date(entry.replacedAt).toLocaleString()} - {entry.title || "Untitled"}</option>}</For>
              </select>
              <select aria-label="Restore fields" value={part()} onChange={e => setPart(e.currentTarget.value)}>
                <option value="both">Code and title</option><option value="code">Code only</option><option value="title">Title only</option>
              </select>
              <p>Current to selected revision</p>
              <pre><Show when={title() !== (props.cell.title ?? "")}>
                <del>- Title: {props.cell.title}{"\n"}</del><ins>+ Title: {title()}{"\n"}</ins>
              </Show>
              <Show when={changes()} fallback={<span>Selected code (comparison timed out):{"\n"}{text()}</span>}>
                <For each={changes()}>{c => c.added ? <ins>+ {c.value}</ins> : c.removed ? <del>- {c.value}</del> : <span>{c.value}</span>}</For>
              </Show></pre>
            </Show>
          </Show>
        </div>
        <div class="modal-footer">
          <Show when={!entries.error && current()}><button onClick={() => void clear()}>Clear cell history</button></Show>
          <span class="modal-footer-gap" />
          <button ref={close} onClick={props.close}>Close</button>
          <button class="primary" disabled={!!entries.error || !current() || same()} onClick={() => props.restore(title(), text())}>Restore as draft</button>
        </div>
      </div>
    </div>
  );
}
