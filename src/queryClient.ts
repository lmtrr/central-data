import { QueryClient } from "@tanstack/solid-query";

export const CACHE_MS = 10 * 60_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      gcTime: CACHE_MS,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});
