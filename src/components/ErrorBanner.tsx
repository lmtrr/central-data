import { Show } from "solid-js";

interface Props {
  error: string | null | undefined;
  onRetry?: () => void;
  retryLabel?: string;
}

export default function ErrorBanner(props: Props) {
  return (
    <Show when={props.error}>
      <div class="error-banner" role="alert">
        <span class="msg">{props.error}</span>
        <Show when={props.onRetry}><button onClick={() => props.onRetry?.()}>{props.retryLabel ?? "Retry"}</button></Show>
      </div>
    </Show>
  );
}
