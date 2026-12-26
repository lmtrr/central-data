import { createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import Modal from "./Modal";
import { dialogRequests, resolveDialog, type DialogRequest } from "../dialogs";

function DialogView(props: { request: DialogRequest }) {
  const request = props.request;
  const [value, setValue] = createSignal(request.kind === "prompt" ? request.initialValue ?? "" : "");
  const [error, setError] = createSignal<string | null>(null);
  const errorId = createUniqueId();
  let input: HTMLInputElement | undefined;

  onMount(() => input?.select());

  function accept() {
    if (request.kind !== "prompt") { resolveDialog(true); return; }
    const answer = value() === request.initialValue ? value() : value().trim();
    const problem = request.problem?.(answer) ?? null;
    if (problem === null) { resolveDialog(answer); return; }
    setError(problem);
    input?.focus();
  }

  // The second click of a double click on the last dialog can reach this one.
  const onFirstClick = (answer: () => void) => (e: MouseEvent) => { if (e.detail <= 1) answer(); };

  return (
    <Modal top class={request.edits ? "dialog rename-review" : "dialog"} role="alertdialog" label={request.title}
      onClose={() => resolveDialog(null)} onEnter={accept}>
      <div class="modal-title">{request.title}</div>
      <div class="modal-body">
        <Show when={request.message}><p class="dialog-message">{request.message}</p></Show>
        <Show when={request.edits}>{edits =>
          <div class="rename-lines"><For each={edits()}>{edit => <>
            <strong>{edit.label}</strong><code>{edit.before}</code><code>{edit.after}</code>
          </>}</For></div>
        }</Show>
        <Show when={request.kind === "prompt"}>
          <input
            ref={input}
            autofocus
            value={value()}
            placeholder={request.kind === "prompt" ? request.placeholder : undefined}
            aria-label={request.title}
            aria-invalid={error() !== null}
            aria-describedby={error() === null ? undefined : errorId}
            onInput={(e) => { setValue(e.currentTarget.value); setError(null); }}
          />
          <Show when={error()}><div id={errorId} class="test-result err" role="alert">{error()}</div></Show>
        </Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button autofocus={request.kind !== "prompt" && request.danger} onClick={onFirstClick(() => resolveDialog(null))}>Cancel</button>
        <button autofocus={request.kind !== "prompt" && !request.danger} class={request.danger ? "danger" : "primary"} onClick={onFirstClick(accept)}>
          {request.confirmLabel ?? "OK"}
        </button>
      </div>
    </Modal>
  );
}

export default function DialogHost() {
  return (
    <For each={dialogRequests()}>
      {(request) => <DialogView request={request} />}
    </For>
  );
}
