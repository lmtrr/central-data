import { errorText } from "../errorText";
import { ErrorBoundary, type JSX } from "solid-js";

// An error in one view must not take the window with it. The tabs and the sidebar stay usable.
export default function ViewBoundary(props: { name: string; children: JSX.Element }) {
  return (
    <ErrorBoundary
      fallback={(error, reset) => {
        console.error(error);
        return (
          <div class="view-error">
            <div class="view-error-title">"{props.name}" cannot be shown</div>
            <div class="view-error-reason">{errorText(error)}</div>
            <button onClick={reset}>Try again</button>
          </div>
        );
      }}
    >
      {props.children}
    </ErrorBoundary>
  );
}
