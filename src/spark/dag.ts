interface DagStageGraph {
  dot: string;
}

export interface DagResult {
  stages: DagStageGraph[];
  edges: { from: number; to: number }[];
}

const GRAPH_DEFAULTS = `  graph [bgcolor="transparent" rankdir=TB nodesep=0.3 ranksep=0.4 fontname="-apple-system" fontsize=11];
  node [shape=box style="rounded,filled" fillcolor="#222224" color="#3A3A3F" fontcolor="#E8E8EA" fontname="-apple-system" fontsize=11 margin="0.12,0.06"];
  edge [color="#6B6B72" arrowsize=0.6];`;
const STAGE_CLUSTER_ATTRS = 'graph [style="rounded" color="#3A3A3F" fontcolor="#9A9AA0" fontsize=11];';
const CLUSTER_ATTRS = 'graph [style="rounded" color="#2A2A2D" fontcolor="#9A9AA0" fontsize=11];';

function innerBody(dot: string): string {
  const open = dot.indexOf("{");
  const close = dot.lastIndexOf("}");
  if (open < 0 || close <= open) return "";
  return dot.slice(open + 1, close);
}

function dotLabel(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '\\"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

// Older Spark versions write "clusterstage_1" and "cluster2" for "graph_stage_1" and "cluster_2".
function cleanBody(dot: string): string {
  return innerBody(dot)
    .replace(/subgraph\s+(?:graph_|cluster)stage_(\d+)\s*\{/g, `subgraph cluster_stage_$1 {\n    ${STAGE_CLUSTER_ATTRS}`)
    .replace(/subgraph\s+cluster_?(\d\w*)\s*\{/g, `subgraph cluster_$1 {\n    ${CLUSTER_ATTRS}`)
    .replace(/\s*labelType="html"/g, "")
    .replace(/label="([^"]*)"/g, (_m, label: string) => `label="${dotLabel(label)}"`);
}

export function mergeDag(result: DagResult): string {
  const bodies = result.stages.map((stage) => cleanBody(stage.dot));
  const edges = result.edges.map((e) => `  ${e.from}->${e.to};`);
  return `digraph G {\n${GRAPH_DEFAULTS}\n${bodies.join("\n")}\n${edges.join("\n")}\n}`;
}

export function svgSize(viewBox: string | null): { width: number; height: number } | null {
  if (!viewBox) return null;
  const parts = viewBox.trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return { width: parts[2], height: parts[3] };
}
