import { useIsFetching } from "@tanstack/solid-query";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { queryClient } from "../queryClient";

/** The icon turns while the connection loads data, so the user sees that a slow server got the request. */
export default function RefreshButton(props: { connId: string; onClick: () => void }) {
  const requests = useIsFetching(() => ({ queryKey: [props.connId] }), () => queryClient);
  return (
    <button class="icon-btn refresh-btn" title="Refresh (⌘R)" aria-busy={requests() > 0} onClick={() => props.onClick()}>
      <RefreshCw />
    </button>
  );
}
