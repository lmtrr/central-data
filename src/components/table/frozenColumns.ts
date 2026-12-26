import { createMemo, createSignal } from "solid-js";

const SCROLL_SPACE = 160;

interface Options {
  viewport: () => number;
  columns: () => { id: string }[];
  width: (id: string) => number;
}

/** The first columns that stay in place when the user scrolls to the side. */
export function createFrozenColumns({ viewport, columns, width }: Options) {
  const [count, setCount] = createSignal(0);
  /** The other columns need space to scroll. */
  const limit = createMemo(() => {
    let available = viewport() - SCROLL_SPACE;
    const last = columns().length - 1;
    for (let i = 0; i < last; i++) {
      available -= width(columns()[i].id);
      if (available < 0) return i;
    }
    return Math.max(0, last);
  });
  const shownCount = () => Math.min(count(), limit());
  const offsets = createMemo(() => {
    const positions = new Map<string, string>();
    let left = 0;
    for (const { id } of columns().slice(0, shownCount())) {
      positions.set(id, `${left}px`);
      left += width(id);
    }
    return positions;
  });
  return { limit, count: shownCount, setCount, offset: (id: string): string | undefined => offsets().get(id) };
}

export type FrozenColumns = ReturnType<typeof createFrozenColumns>;
