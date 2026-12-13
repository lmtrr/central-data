import { indexResult, type IndexRequest } from "./resultIndex";

let data = "";
self.onmessage = ({ data: request }: MessageEvent<IndexRequest>) => {
  data = request.data ?? data;
  const offsets = indexResult(data, request);
  self.postMessage({ revision: request.revision, offsets }, { transfer: [offsets.buffer] });
};
