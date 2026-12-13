import { createSignal, For, onMount, Show } from "solid-js";
import { dialogRequest, resolveDialog, type DialogRequest } from "../dialogs";

function DialogView(props: { request: DialogRequest }) {
  const request = props.request;
  const [value, setValue] = createSignal(request.kind === "prompt" ? request.initialValue ?? "" : "");
  let input: HTMLInputElement | undefined;
  let confirmButton: HTMLButtonElement | undefined;

  onMount(() => {
    if (!input) { confirmButton?.focus(); return; }
    input.focus();
    input.select();
  });

  function accept() {
    resolveDialog(request.kind === "prompt" ? value() : true);
  }

  function onKeyDown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); resolveDialog(null); return; }
    if (e.key === "Enter" && e.target === input) { e.preventDefault(); accept(); }
  }

  return (
    <div class="modal-overlay top" onMouseDown={(e) => { if (e.target === e.currentTarget) resolveDialog(null); }}>
      <div class="modal dialog" classList={{ "rename-review": !!request.edits }} role="alertdialog" aria-label={request.title} onKeyDown={onKeyDown}>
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
              value={value()}
              placeholder={request.kind === "prompt" ? request.placeholder : undefined}
              onInput={(e) => setValue(e.currentTarget.value)}
            />
          </Show>
        </div>
        <div class="modal-footer">
          <span class="modal-footer-gap" />
          <button onClick={() => resolveDialog(null)}>Cancel</button>
          <button ref={confirmButton} class={request.danger ? "danger" : "primary"} onClick={accept}>
            {request.confirmLabel ?? "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DialogHost() {
  return (
    <Show when={dialogRequest()} keyed>
      {(request) => <DialogView request={request} />}
    </Show>
  );
}
