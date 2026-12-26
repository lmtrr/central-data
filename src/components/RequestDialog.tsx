import { createSignal, Show, type JSX, type Ref } from "solid-js";
import Modal from "./Modal";

interface Props {
  label: string;
  title: string;
  /** The text of the main button. */
  action: string;
  /** The text of the main button while the request runs. */
  activeAction: string;
  isDanger?: boolean;
  canSend?: boolean;
  /** Gives the reason when the request cannot go out with the present content. */
  problem?: () => string | null;
  /** The dialog closes after this request. If it fails, the dialog stays open and shows the error. */
  send: () => Promise<void>;
  /** An error from outside the request. */
  error?: string | null;
  hasChanges?: () => boolean;
  /** Runs when the user presses Enter in a field. Without it, only a click on the main button sends the request. */
  onEnter?: (submit: () => void) => void;
  onClose: () => void;
  ref?: Ref<HTMLDivElement>;
  children: JSX.Element;
}

/** A dialog with fields that sends one request. A closed dialog cannot show an error, so it stays open during the request. */
export default function RequestDialog(props: Props) {
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const canSubmit = () => !sending() && props.canSend !== false;

  async function submit() {
    if (!canSubmit()) return;
    const problem = props.problem?.() ?? null;
    setError(problem);
    if (problem) return;
    setSending(true);
    try {
      await props.send();
      props.onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal class="conn-form" label={props.label} busy={sending()} hasChanges={props.hasChanges} onClose={props.onClose}
      onEnter={props.onEnter && (() => { if (!sending()) props.onEnter!(() => void submit()); })}>
      <div class="modal-title">{props.title}</div>
      <div ref={props.ref} class="modal-body">
        {props.children}
        <Show when={error() ?? props.error}>{(text) => <div class="test-result err" role="alert">{text()}</div>}</Show>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-gap" />
        <button disabled={sending()} onClick={() => props.onClose()}>Cancel</button>
        <button class={props.isDanger ? "danger" : "primary"} disabled={!canSubmit()} onClick={() => void submit()}>
          {sending() ? props.activeAction : props.action}
        </button>
      </div>
    </Modal>
  );
}
