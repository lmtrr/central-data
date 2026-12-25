import { createSignal } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";

const HISTORY_LIMIT = 50;

interface Location { id: string; cursor: number }

interface Options {
  selected: () => string | null;
  editor: (id: string) => EditorHandle | undefined;
  exists: (id: string) => boolean;
  show: (id: string) => void;
}

/** The places in the code that the user left with a jump, as in a browser. */
export function cellLocations({ selected, editor, exists, show }: Options) {
  const [back, setBack] = createSignal<Location[]>([]);
  const [forward, setForward] = createSignal<Location[]>([]);

  function current(): Location | undefined {
    const id = selected();
    return id ? { id, cursor: editor(id)?.cursor() ?? 0 } : undefined;
  }

  function travel(previous: boolean) {
    const stack = previous ? back() : forward();
    const index = stack.findLastIndex(item => exists(item.id));
    (previous ? setBack : setForward)(stack.slice(0, Math.max(index, 0)));
    if (index < 0) return;
    const here = current();
    if (here) (previous ? setForward : setBack)(items => [...items, here].slice(-HISTORY_LIMIT));
    const { id, cursor } = stack[index];
    show(id);
    const target = editor(id);
    if (!target) return;
    const text = target.text();
    const pos = Math.min(cursor, text.length);
    void target.select(pos, pos, text);
  }

  return {
    current,
    travel,
    canGoBack: () => back().length > 0,
    canGoForward: () => forward().length > 0,
    remember() {
      const here = current();
      if (!here) return;
      setBack(items => [...items, here].slice(-HISTORY_LIMIT));
      setForward([]);
    },
  };
}
