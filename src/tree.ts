const TREE_CHEV_W = 16;
const TREE_CHEV_GAP = 4;

export function treeIndent(depth: number): number {
  return depth * (TREE_CHEV_W + TREE_CHEV_GAP);
}
