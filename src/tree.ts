export const TREE_CHEV_W = 16;
export const TREE_CHEV_GAP = 4;
export const TREE_ICON_W = 16;
export const TREE_ICON_GAP = 6;

export function treeIndent(depth: number): number {
  return depth * (TREE_CHEV_W + TREE_CHEV_GAP);
}
