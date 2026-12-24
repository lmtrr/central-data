import Info from "lucide-solid/icons/info";

/** For a failure that is usual, so the red error banner does not apply. */
export default function RetryNote(props: { text: string; onRetry: () => void }) {
  return (
    <div class="console-note info">
      <Info size={14} />
      <span>{props.text}</span>
      <button onClick={() => props.onRetry()}>Retry</button>
    </div>
  );
}
