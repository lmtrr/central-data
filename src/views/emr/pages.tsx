import { Show } from "solid-js";
import { unwrap } from "solid-js/store";
import { createInfiniteQuery } from "@tanstack/solid-query";
import { errorText } from "../../errorText";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { callSidecar } from "../../sidecar";
import { cacheMs, queryClient } from "../spark/query";

export interface Page { marker: string | null }

export function emrPages<P extends Page>(conn: () => Connection, method: string, params: () => Record<string, unknown>) {
  const query = createInfiniteQuery(() => {
    const request = params();
    return {
      queryKey: [conn().id, method, request] as const,
      queryFn: ({ pageParam }: { pageParam: string | null }) => callSidecar<P>(
        method, { ...connExtras(conn()), ...request, ...(pageParam ? { marker: pageParam } : {}) }, conn().id),
      gcTime: cacheMs(method),
      initialPageParam: null as string | null,
      getNextPageParam: (last: P) => last.marker,
    };
  }, () => queryClient);
  const loadMore = () => void query.fetchNextPage();
  return {
    pages: () => unwrap(query.data?.pages),
    loadedAt: () => query.dataUpdatedAt,
    loading: () => query.isLoading || query.isFetchingNextPage,
    fetching: () => query.isFetching,
    error: () => (query.error ? errorText(query.error) : null),
    hasMore: () => query.hasNextPage,
    loadMore,
    retry: () => (query.isFetchNextPageError ? loadMore() : void query.refetch()),
  };
}

export function PartialNote(props: { list: ReturnType<typeof emrPages>; loaded: string }) {
  return (
    <Show when={props.list.hasMore()}>
      <div class="console-note info">
        <span>This list is partial. The app loaded {props.loaded}. The filter and the sort use only the loaded items.</span>
        <button disabled={props.list.fetching()} onClick={props.list.loadMore}>Load more</button>
      </div>
    </Show>
  );
}
