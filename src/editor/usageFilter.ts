import { language } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { languageFor } from "../zeppelin/languages";
import { parseInterpreter } from "../zeppelin/directive";
import type { ZeppelinParagraph } from "../zeppelin/types";
import { languageExtension } from "./languages";

export async function usageFilter(kind: string) {
  const extensions = await languageExtension(kind);
  const parser = EditorState.create({ extensions }).facet(language)!.parser;
  const cache = new WeakMap<ZeppelinParagraph, { text: string; tree: ReturnType<typeof parser.parse> }>();
  return {
    kind,
    accepts(cell: ZeppelinParagraph, text: string, fallback: string | null | undefined, pos: number) {
      const directive = parseInterpreter(text);
      if (languageFor(directive ?? fallback) !== kind) return false;
      const prefix = directive ? /^\s*%[\w.-]+(?:\([^\n]*?\))?[ \t]*/.exec(text)?.[0].length ?? 0 : 0;
      if (pos < prefix) return false;
      let entry = cache.get(cell);
      if (entry?.text !== text) {
        entry = { text, tree: parser.parse(text.slice(prefix)) };
        cache.set(cell, entry);
      }
      const node = entry.tree.resolveInner(pos - prefix, 1);
      return !/comment|string/i.test(node.name);
    },
  };
}
