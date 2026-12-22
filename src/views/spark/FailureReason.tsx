import { errorSummary } from "./failure";

export default function FailureReason(props: { title: string; text: string }) {
  return (
    <details class="error-banner failure-reason">
      <summary><strong>{props.title}:</strong> {errorSummary(props.text)}</summary>
      <pre>{props.text}</pre>
    </details>
  );
}
