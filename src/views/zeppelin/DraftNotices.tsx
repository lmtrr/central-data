import { For, Show } from "solid-js";
import { copyOrReport } from "../../clipboard";
import TextDiff from "../../components/TextDiff";
import { confirmDialog } from "../../dialogs";
import { reportError, reportInfo } from "../../status";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";

interface Draft { id: string; title: string; text: string }

interface Props {
  notebook: Notebook;
  edits: ReturnType<typeof createCellEdits>;
  /** The drafts of cells that are not in the note now. */
  missing: Draft[];
  restore: (copy: { title: string; text: string }) => Promise<boolean>;
  discard: (id: string) => void;
}

/** The edits that the server does not have, with the choices for each of them. */
export default function DraftNotices(props: Props) {
  const { ids, select, isDisposed } = props.notebook;
  const { edits } = props;
  const { drafts } = edits;
  const inNote = (pids: Iterable<string>) => [...pids].filter(id => ids().includes(id));
  const reviewed = () => inNote(drafts.reviews().keys());
  const unconfirmed = () => inNote(drafts.unconfirmed().keys()).filter(id => !drafts.reviews().has(id));

  return (
    <>
      <For each={props.missing}>{draft =>
        <div class="error-banner draft-review">
          <details class="msg">
            <summary>Cell no longer in this note. Local draft: {draft.title || draft.id}</summary>
            <pre>{draft.text}</pre>
          </details>
          <button onClick={() => copyOrReport(draft.text)}>Copy draft</button>
          <button onClick={async () => {
            if (!await confirmDialog({ title: "Add this draft as a new cell?", confirmLabel: "Add cell" })) return;
            if (isDisposed() || !props.missing.includes(draft)) return;
            if (await props.restore({ title: draft.title, text: draft.text })) {
              reportInfo("Cell added. Check it before discarding the local draft.");
            }
          }}>Restore as new cell</button>
          <button onClick={async () => {
            if (!await confirmDialog({ title: "Discard this local draft?", confirmLabel: "Discard", danger: true })) return;
            if (isDisposed() || !props.missing.includes(draft)) return;
            props.discard(draft.id);
          }}>Discard draft</button>
        </div>
      }</For>
      <For each={unconfirmed()}>
        {pid => <div class="error-banner draft-review">
          <span class="msg save-reason">Cell {ids().indexOf(pid) + 1} is not saved. {drafts.unconfirmed().get(pid)}</span>
          <button onClick={() => select(pid)}>Go to cell</button>
          <button onClick={() => { edits.retry(pid); }}>Retry save</button>
          <button onClick={() => void edits.discardUnconfirmed(pid)}>Use server</button>
        </div>}
      </For>
      <For each={reviewed()}>
        {pid => <Show when={drafts.reviews().get(pid)}>{review => {
          let details!: HTMLDetailsElement;
          return <div class="error-banner draft-review">
            <details class="msg" ref={details}>
              <summary>Cell {ids().indexOf(pid) + 1}: {review().recovered ? "Recovered local draft" : "Server text changed"}. Compare before saving.</summary>
              <div class="draft-legend">- Server copy, + Local draft</div>
              <pre class="text-diff"><Show when={review().remote.title !== review().local.title}>
                <del>- Title: {review().remote.title}</del><ins>+ Title: {review().local.title}</ins>
              </Show>
              <TextDiff before={review().remote.text} after={review().local.text} /></pre>
            </details>
            <button onClick={() => select(pid)}>Go to cell</button>
            <Show when={review().base}><button onClick={() => void edits.merge(pid, () => { details.open = true; }).catch(reportError)}>Combine edits</button></Show>
            <button onClick={() => edits.useServer(pid)}>Use server</button>
            <button onClick={() => edits.keepLocal(pid)}>Save local</button>
          </div>;
        }}</Show>}
      </For>
    </>
  );
}
