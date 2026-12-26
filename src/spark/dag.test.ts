import { expect, it } from "vitest";
import { mergeDag } from "./dag";

it("gives the boxes of old and new Spark versions the same names and styles", () => {
  const graph = (stage: string, scope: string) =>
    mergeDag({ stages: [{ dot: `digraph G { subgraph ${stage} { label="Stage 9"; subgraph ${scope} { 7 [label="RDD [7]"]; } } }` }], edges: [] });
  const old = graph("clusterstage_9", "cluster29");
  expect(old).toBe(graph("graph_stage_9", "cluster_29"));
  expect(old).toMatch(/subgraph cluster_stage_9 \{\s+graph \[style="rounded"/);
  expect(old).toMatch(/subgraph cluster_29 \{\s+graph \[style="rounded"/);
});
