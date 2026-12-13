import { resultIndexer, type IndexRequest } from "./resultIndex";

const index = resultIndexer();
self.onmessage = ({ data: request }: MessageEvent<IndexRequest>) => {
  const offsets = index(request);
  self.postMessage({ revision: request.revision, offsets }, { transfer: [offsets.buffer] });
};
