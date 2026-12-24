import { createSignal, For, onMount, Show } from "solid-js";
import Modal from "./Modal";
import { dialogRequest, resolveDialog, type DialogRequest } from "../dialogs";

function DialogView(props: { request: DialogRequest }) {
  const request = props.request;
  const [value, setValue] = createSignal(request.kind === "prompt" ? request.initialValue ?? "" : "");
  const [error, setError] = createSignal<string | null>(null);
  let input: HTMLInputElement | undefined;

  onMount(() => input?.select());

  function accept() {
    if (request.kind !== "prompt") { resolveDialog(true); return; }
    const problem = request.problem?.(value().trim()) ?? null;
    if (problem === null) { resolveDialog(value()); return; }
    setError(problem);
    input?.focus();
  }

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
            aria-invalid={error() !== null}
            onInput={(e) => { setValue(e.currentTarget.value); setError(null); }}
          />
          <Show when={error()}><div class="test-result err" role="alert">{error()}</div></Show>
        </Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button autofocus={request.kind !== "prompt" && request.danger} onClick={() => resolveDialog(null)}>Cancel</button>
        <button autofocus={request.kind !== "prompt" && !request.danger} class={request.danger ? "danger" : "primary"} onClick={accept}>
          {request.confirmLabel ?? "OK"}
        </button>
      </div>
    </Modal>
  );
}

export default function DialogHost() {
  return (
    <Show when={dialogRequest()} keyed>
      {(request) => <DialogView request={request} />}
    </Show>
  );
}
