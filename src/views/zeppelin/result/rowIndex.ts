import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { SortingState } from "@tanstack/solid-table";
import { indexedRows, type IndexRequest, type IndexResponse } from "../../../zeppelin/resultIndex";

const WORKER_THRESHOLD = 1_000_000;

interface Options {
  data: () => string;
  query: () => string;
  column: () => number;
  sorting: () => SortingState;
}

/** The filter and the sort of a large result run in a worker, so the window stays responsive. */
export function createRowIndex({ data, query, column, sorting }: Options) {
  const [hasFailed, setHasFailed] = createSignal(false);
  const [offsets, setOffsets] = createSignal<Uint32Array>();
  const isLarge = createMemo(() => data().length >= WORKER_THRESHOLD && typeof Worker !== "undefined" && !hasFailed());
  let worker: Worker | undefined;
  let running: number | undefined;
  let queued: IndexRequest | undefined;
  let revision = 0;
  // The worker keeps the data, so the app sends it only after a change.
  let sent: string | undefined;

  function release() {
    worker?.terminate();
    worker = undefined;
    running = undefined;
    queued = undefined;
    sent = undefined;
    revision++;
  }
  onCleanup(release);

  function fail() {
    release();
    setHasFailed(true);
  }

  function onAnswer({ data: answer }: MessageEvent<IndexResponse>) {
    if (answer.revision !== running) return;
    running = undefined;
    const next = queued;
    queued = undefined;
    if (next) return send(next);
    if (answer.revision === revision) setOffsets(answer.offsets);
  }

  function send(request: IndexRequest) {
    try {
      worker ??= new Worker(new URL("../../../zeppelin/result.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = onAnswer;
      worker.onerror = fail;
      running = request.revision;
      worker.postMessage(request);
      if (request.data !== undefined) sent = request.data;
    } catch {
      fail();
    }
  }

  createEffect(() => {
    setOffsets(undefined);
    if (!isLarge()) return release();
    const request = {
      query: query(), column: column(), sorting: sorting(), revision: ++revision, data: sent === data() ? undefined : data(),
    };
    if (running === undefined) send(request);
    else queued = request;
  });

  const rows = createMemo(() => indexedRows(data(), offsets() ?? new Uint32Array()));
  return { isLarge, isReady: () => offsets() !== undefined, rows };
}
